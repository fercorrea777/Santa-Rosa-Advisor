/**
 * Cliente del Copiloto contra la API de Anthropic (Claude Haiku 5.5).
 *
 * VUELVE LA API DE ANTHROPIC (pedido de Croman, 24/10/2026: «usemos el API de
 * Haiku para responder en el Copiloto y en el globito»). Entre el 02/09 y esta
 * fecha el Copiloto corrió sobre Gemma en el Ollama del servidor (ollama.ts);
 * ese cliente sigue ahí y se elige con `COPILOTO_PROVEEDOR=ollama`, que es el
 * freno de mano si la API cae o se acaba el crédito.
 *
 * Mismo contrato que `responderConGemma`: recibe el prompt, el historial y las
 * herramientas locales (SQL de solo lectura, Hermes, Cars, internet) y devuelve
 * la respuesta final. El bucle de herramientas está escrito a mano en vez de
 * usar el `toolRunner` del SDK, por tres motivos: se registra qué herramientas
 * se usaron y cuántos tokens costó cada pregunta, los errores de la API se
 * convierten en mensajes que la persona entiende (en su idioma), y el tope de
 * pasos es nuestro.
 *
 * MEDIDO CONTRA LA API REAL EL 24/10/2026 (claude-haiku-5-5):
 *   - `temperature` está DEPRECADO en este modelo: mandarlo da 400
 *     («`temperature` is deprecated for this model»). No se manda. La
 *     estabilidad de las cifras la da el prompt (citar tal cual lo que
 *     devuelve la herramienta), no la temperatura.
 *   - Devuelve bloques `thinking` junto a los `tool_use`. Al seguir el
 *     bucle hay que devolver el `content` del asistente ENTERO, con esos
 *     bloques tal como vinieron: es lo que hace `mensajes.push(...)` abajo.
 *   - `cache_control` en el sistema y en la última herramienta funciona: la
 *     segunda vuelta del bucle (y la siguiente pregunta, dentro de los cinco
 *     minutos) lee el prefijo de la caché en vez de pagarlo entero. El prompt
 *     está armado para eso (lo variable, al final: ver copiloto-contexto.ts).
 *
 * IDIOMA. Lo que va y vuelve del modelo es castellano y se queda así. Lo que ve
 * la persona (errores de la API, «me quedé sin pasos») se traduce con el `t`
 * del pedido.
 */

import Anthropic from "@anthropic-ai/sdk";
import type { T } from "@/lib/i18n/traducir";
import type { HerramientaLocal, ResultadoCopiloto } from "@/lib/copiloto/ollama";

export const MODELO_CLAUDE = process.env.COPILOTO_MODELO_CLAUDE ?? "claude-haiku-5-5";

/** Cuánto de un resultado de herramienta le llega al modelo. Una consulta que
 *  devuelve cientos de miles de caracteres no lo hace más listo, solo más lento
 *  y más caro: se corta y se le avisa. */
const MAX_CHARS_RESULTADO = 60_000;

/** Tiempo máximo de cada llamada a la API. El SDK reintenta solo los 429 y los
 *  5xx (`maxRetries`), así que este es el tope de CADA intento. */
const TIMEOUT_MS = Number(process.env.COPILOTO_TIMEOUT_MS ?? 90_000);

/** Un error de la API ya convertido en algo que se le puede mostrar a la
 *  persona. `estado` es el HTTP con el que la ruta le contesta al navegador. */
export class ErrorModelo extends Error {
  readonly estado: number;
  constructor(estado: number, mensaje: string) {
    super(mensaje);
    this.name = "ErrorModelo";
    this.estado = estado;
  }
}

export interface UsoClaude {
  llamadas: number;
  entrada: number;
  salida: number;
  /** Tokens leídos de la caché (se pagan a una fracción). */
  cacheLeido: number;
  /** Tokens escritos en la caché (se pagan un poco más, una vez). */
  cacheCreado: number;
}

export interface ResultadoClaude extends ResultadoCopiloto {
  uso: UsoClaude;
}

let cliente: Anthropic | null = null;

/** Un solo cliente por proceso: reusa las conexiones. Lee ANTHROPIC_API_KEY (y
 *  ANTHROPIC_BASE_URL, que sirve para apuntar a un simulador en las pruebas)
 *  del entorno. */
function clienteAnthropic(): Anthropic {
  if (!cliente) cliente = new Anthropic({ maxRetries: 2, timeout: TIMEOUT_MS });
  return cliente;
}

/** Hay con qué hablarle a Anthropic. */
export function hayClaveAnthropic(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

function aErrorModelo(e: unknown, t: T): ErrorModelo {
  if (e instanceof ErrorModelo) return e;
  if (e instanceof Anthropic.APIConnectionTimeoutError) {
    return new ErrorModelo(504, t("El modelo no respondió a tiempo. Probá de nuevo."));
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return new ErrorModelo(503, t("No se pudo contactar al modelo. Probá de nuevo en un momento."));
  }
  if (e instanceof Anthropic.APIError) {
    const estado = e.status ?? 502;
    console.error("Copiloto/Claude:", estado, e.message.slice(0, 300));
    if (estado === 401 || estado === 403) {
      return new ErrorModelo(502, t("La clave de la API del modelo no es válida. Avisá a quien administra el tablero."));
    }
    if (estado === 429) {
      return new ErrorModelo(429, t("El modelo está recibiendo demasiados pedidos a la vez. Probá de nuevo en un momento."));
    }
    if (estado === 400 && /credit balance|billing/i.test(e.message)) {
      return new ErrorModelo(502, t("La cuenta del modelo se quedó sin crédito. Avisá a quien administra el tablero."));
    }
    if (estado >= 500) {
      return new ErrorModelo(503, t("El modelo no está disponible en este momento. Probá de nuevo en un momento."));
    }
    return new ErrorModelo(502, t("El modelo rechazó el pedido ({status}): {detalle}", {
      status: estado,
      detalle: e.message.slice(0, 200),
    }));
  }
  console.error("Copiloto/Claude:", e);
  return new ErrorModelo(500, t("El copiloto falló: {mensaje}", { mensaje: (e as Error).message }));
}

/** La API exige que el primer mensaje sea del usuario y que los roles se
 *  alternen. El historial del navegador ya alterna; lo que puede pasar es que
 *  el recorte de los últimos N turnos deje un mensaje del asistente al
 *  principio. Se descartan esos, y se une lo que quede consecutivo del mismo
 *  rol (no debería, pero un historial viejo de otra versión puede traerlo). */
export function normalizarTurnos(
  turnos: { role: "user" | "assistant"; content: string }[]
): Anthropic.MessageParam[] {
  const salida: Anthropic.MessageParam[] = [];
  for (const turno of turnos) {
    if (!salida.length && turno.role !== "user") continue;
    const ultimo = salida[salida.length - 1];
    if (ultimo && ultimo.role === turno.role && typeof ultimo.content === "string") {
      ultimo.content = `${ultimo.content}\n\n${turno.content}`;
    } else {
      salida.push({ role: turno.role, content: turno.content });
    }
  }
  return salida;
}

function recortar(resultado: string): string {
  if (resultado.length <= MAX_CHARS_RESULTADO) return resultado;
  return (
    resultado.slice(0, MAX_CHARS_RESULTADO) +
    // i18n-ignore (resultado de herramienta: lo lee el modelo, no la persona)
    `\n[RECORTADO: se muestran ${MAX_CHARS_RESULTADO} de ${resultado.length} caracteres. Acotá la consulta.]`
  );
}

export async function responderConClaude(params: {
  /** El prompt base: lo grande y estable, que se guarda en la caché. */
  system: string;
  /** Lo que cambia con cada pedido (la pantalla que mira la persona, el
   *  formato breve del globito, el idioma): va aparte para no romper la caché
   *  del prompt base. */
  extra?: string;
  turnos: { role: "user" | "assistant"; content: string }[];
  herramientas: HerramientaLocal[];
  t: T;
  maxTokens: number;
  maxIteraciones: number;
}): Promise<ResultadoClaude> {
  const { t } = params;
  const api = clienteAnthropic();

  const system: Anthropic.TextBlockParam[] = [
    { type: "text", text: params.system, cache_control: { type: "ephemeral" } },
  ];
  if (params.extra) system.push({ type: "text", text: params.extra });

  const tools: Anthropic.Tool[] = params.herramientas.map((h, i) => ({
    name: h.nombre,
    description: h.descripcion,
    input_schema: h.parametros as Anthropic.Tool.InputSchema,
    // La caché va en la última herramienta: cubre todas.
    ...(i === params.herramientas.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
  }));

  const mensajes = normalizarTurnos(params.turnos);
  const porNombre = new Map(params.herramientas.map((h) => [h.nombre, h]));
  const usadas: string[] = [];
  const uso: UsoClaude = { llamadas: 0, entrada: 0, salida: 0, cacheLeido: 0, cacheCreado: 0 };

  for (let i = 0; i < params.maxIteraciones; i++) {
    let r: Anthropic.Message;
    try {
      r = await api.messages.create({
        model: MODELO_CLAUDE,
        max_tokens: params.maxTokens,
        system,
        tools,
        messages: mensajes,
      });
    } catch (e) {
      throw aErrorModelo(e, t);
    }
    uso.llamadas += 1;
    uso.entrada += r.usage.input_tokens;
    uso.salida += r.usage.output_tokens;
    uso.cacheLeido += r.usage.cache_read_input_tokens ?? 0;
    uso.cacheCreado += r.usage.cache_creation_input_tokens ?? 0;

    if (r.stop_reason !== "tool_use") {
      const texto = r.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      return {
        respuesta: texto || t("No obtuve respuesta. Probá reformular."),
        herramientasUsadas: usadas,
        truncada: r.stop_reason === "max_tokens",
        uso,
      };
    }

    // El contenido del asistente entero, con sus bloques de razonamiento tal
    // como vinieron: la API los necesita de vuelta para seguir el hilo.
    mensajes.push({ role: "assistant", content: r.content as Anthropic.ContentBlockParam[] });

    const llamadas = r.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const resultados = await Promise.all(
      llamadas.map(async (llamada): Promise<Anthropic.ToolResultBlockParam> => {
        const h = porNombre.get(llamada.name);
        if (!h) {
          return {
            type: "tool_result",
            tool_use_id: llamada.id,
            is_error: true,
            // i18n-ignore (resultado de herramienta: lo lee el modelo, no la persona)
            content: JSON.stringify({ error: `No existe la herramienta ${llamada.name}` }),
          };
        }
        usadas.push(h.nombre);
        try {
          const salida = await h.ejecutar((llamada.input ?? {}) as Record<string, unknown>);
          return { type: "tool_result", tool_use_id: llamada.id, content: recortar(salida) };
        } catch (e) {
          return {
            type: "tool_result",
            tool_use_id: llamada.id,
            is_error: true,
            content: JSON.stringify({ error: (e as Error).message }),
          };
        }
      })
    );
    mensajes.push({ role: "user", content: resultados });
  }

  return {
    respuesta: t(
      "Me quedé sin pasos antes de llegar a una respuesta. Probá una pregunta " +
      "más acotada (una marca, un período)."
    ),
    herramientasUsadas: usadas,
    truncada: true,
    uso,
  };
}
