import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getDb } from "@/lib/cadam/db";
import { armarBloquePantalla, armarSystemPrompt } from "@/lib/cadam/copiloto-contexto";
import { leerSesion, NOMBRE_COOKIE } from "@/lib/auth/sesion";
import { anotarFallo, bloqueadoPor, ipDe } from "@/lib/auth/freno";
import {
  ErrorModelo, hayClaveAnthropic, MODELO_CLAUDE, responderConClaude,
} from "@/lib/copiloto/claude";
import { getInformesPorSemana, getInformesRecientes } from "@/lib/informes/db";
import {
  getDocumentoConocimiento, getIndiceConocimiento,
} from "@/lib/informes/conocimiento";
import {
  getEstadoSyncPropio, getStockPropio, getVentasPropias,
} from "@/lib/informes/propios";
import {
  anioActual, resumenAsesores, resumenDemanda, resumenPauta, resumenPedido, resumenPresupuesto, resumenRivales,
} from "@/lib/informes/tablero";
import { getCobertura } from "@/lib/cadam/mercado";
import {
  modeloCopiloto, responderConGemma, type HerramientaLocal,
} from "@/lib/copiloto/ollama";
import { buscar, leerPagina } from "@/lib/copiloto/web";
import { getI18n } from "@/lib/i18n/servidor";
import type { T } from "@/lib/i18n/traducir";

/**
 * Copiloto de inteligencia comercial.
 *
 * PROVEEDOR: desde el 24/10/2026 la API de Anthropic con Claude Haiku 5.5
 * (src/lib/copiloto/claude.ts), por pedido de Croman: «usemos el API de Haiku
 * para responder en el Copiloto y en el globito». Entre el 02/09 y esa fecha
 * corrio Gemma 4 sobre el Ollama del propio servidor (src/lib/copiloto/
 * ollama.ts, con los limites medidos de la placa), que sigue disponible:
 * `COPILOTO_PROVEEDOR=ollama` lo vuelve a elegir sin tocar codigo, y sin
 * ANTHROPIC_API_KEY en el entorno cae solo a Ollama. El Copiloto de pantalla
 * completa y el globito flotante (components/copiloto/globito-flotante.tsx)
 * son dos caras del mismo endpoint: el globito manda `modo: "globito"` y la
 * pantalla que mira la persona, y recibe respuestas mas cortas.
 *
 * Las herramientas son SIEMPRE las locales, con cualquier proveedor: web_search,
 * web_fetch y code_execution son tools SERVIDAS por Anthropic y no se usan,
 * para que el Copiloto se comporte igual con Haiku que con Gemma. Las que leen
 * nuestros datos son locales; y desde el 15/09/2026 buscar_en_internet y
 * leer_pagina (src/lib/copiloto/web.ts) reemplazan a las de Anthropic. Croman:
 * "si no encuentra lo que se le pregunte que pueda buscar en internet".
 *
 * El modelo responde preguntas en lenguaje natural con estas fuentes:
 * - consultar_base: SQL de solo lectura sobre la MISMA base SQLite que
 *   alimenta los dashboards. Es la unica fuente de verdad para cifras de
 *   matriculacion/importacion.
 * - leer_informe_competencia: informes semanales ya generados.
 * - leer_conocimiento_competencia: lo que releva Hermes (precios y
 *   promociones de competencia).
 * - leer_operacion_propia: nuestra facturacion y stock (API de Cars).
 *
 * Seguridad de consultar_base (sin cambios):
 * - La conexion de la app ya se abre con { readonly: true } (db.ts), y
 *   ademas se valida que el texto sea UNA unica sentencia SELECT/WITH
 *   (sin PRAGMA/ATTACH/etc.). Doble cinturon.
 * - El resultado se trunca a 200 filas: si Claude necesita mas, tiene
 *   que agregar (GROUP BY), que es lo que corresponde.
 */

export const runtime = "nodejs";
// La respuesta depende de la base y del historial: nunca cachear.
export const dynamic = "force-dynamic";

const MAX_FILAS = 200;
const MAX_TURNOS = 40; // historial maximo que aceptamos del cliente

/**
 * Cuanto conocimiento de Hermes entra en una llamada. El vault son ~69 KB:
 * mandarlo entero reventaria el num_ctx de 16k con el que corre Gemma (ver
 * ollama.ts) y el modelo perderia el principio de la conversacion sin avisar.
 *
 * El tope es POR LLAMADA, no por documento, y por eso son dos numeros. Con un
 * tope fijo por documento, el benchmark (9.066 caracteres) se cortaba por 66
 * caracteres contra un limite de 9.000 — justo el final, que es donde suelen
 * estar las tablas. Ahora un documento solo puede usar hasta 12.000 y el
 * conjunto hasta 26.000, asi que el caso comun (benchmark + promociones =
 * 16 KB) entra COMPLETO y solo se recorta cuando de verdad no cabe.
 */
const MAX_DOCS = 3;
const MAX_CHARS_DOC = 12_000;
const MAX_CHARS_TOTAL = 26_000;

/** Anota que fuente se uso, para poder mostrarselo al que pregunta. Un
 *  gerente que ve "salio del benchmark del 03/08" confia distinto que uno
 *  que lee un parrafo sin procedencia. La fuente se anota YA TRADUCIDA al
 *  idioma de quien pregunta (`anotar(t("…"))`): es lo que ve en pantalla. */
type Anotar = (fuente: string) => void;
// El tope de iteraciones del bucle de herramientas vive ahora en
// src/lib/copiloto/ollama.ts, junto al bucle que lo usa.

// i18n-ignore-start (todo hasta el final de las herramientas es texto PARA EL MODELO: descripciones,
// parámetros y resultados JSON de las herramientas. Se queda en castellano. Lo único que ve la persona de
// esta zona son las fuentes de `anotar(t("…"))`, que sí van traducidas)
const PROHIBIDAS =
  /\b(insert|update|delete|drop|alter|create|replace|attach|detach|pragma|vacuum|reindex|begin|commit|rollback)\b/i;

function ejecutarSql(consulta: string): string {
  const limpia = consulta.trim().replace(/;+\s*$/, "");
  if (!/^\s*(select|with)\b/i.test(limpia) || PROHIBIDAS.test(limpia) ||
      limpia.includes(";")) {
    return JSON.stringify({
      error: "Solo se permite una única sentencia SELECT (o WITH ... SELECT).",
    });
  }
  try {
    const filas = getDb().prepare(limpia).all();
    const truncado = filas.length > MAX_FILAS;
    return JSON.stringify({
      filas: truncado ? filas.slice(0, MAX_FILAS) : filas,
      total_filas: filas.length,
      truncado_a: truncado ? MAX_FILAS : undefined,
      nota: truncado
        ? "Resultado truncado: agregá con GROUP BY en vez de pedir filas sueltas."
        : undefined,
    });
  } catch (e) {
    return JSON.stringify({ error: `SQL inválido: ${(e as Error).message}` });
  }
}

const tConsultarBase = (anotar: Anotar, t: T): HerramientaLocal => ({
  nombre: "consultar_base",
  descripcion:
    "Ejecuta una consulta SQL de SOLO LECTURA (SELECT) sobre la base de " +
    "matriculaciones e importaciones de CADAM. Usala para toda cifra que " +
    "vayas a afirmar sobre el mercado interno. Preferí agregaciones (GROUP " +
    "BY) a filas sueltas; el resultado se trunca a 200 filas.",
  parametros: {
    type: "object",
    properties: {
      sql: {
        type: "string",
        description:
          "Una única sentencia SELECT (o WITH ... SELECT). Consultá las " +
          "vistas v_matriculacion, v_importacion, v_importacion_camion, " +
          "v_importacion_nev y carga_log.",
      },
    },
    required: ["sql"],
    additionalProperties: false,
  },
  ejecutar: (input) => {
    anotar(t("CADAM / DNRA — matriculación e importación"));
    return ejecutarSql((input as { sql: string }).sql);
  },
});

async function leerInformes(input: { semana?: string }): Promise<string> {
  try {
    const filas = input.semana
      ? await getInformesPorSemana(input.semana)
      : await getInformesRecientes(12);
    return JSON.stringify({ informes: filas });
  } catch (e) {
    return JSON.stringify({ error: `No se pudo leer informes: ${(e as Error).message}` });
  }
}

const tLeerInformeCompetencia = (anotar: Anotar, t: T): HerramientaLocal => ({
  nombre: "leer_informe_competencia",
  descripcion:
    "Lee los informes semanales de competencia/mercado ya generados " +
    "(precios, noticias, redes, tendencias globales y resumen ejecutivo). " +
    "Solo lectura. Si no pasás 'semana', trae los últimos 12 informes " +
    "guardados (de cualquier semana/dimensión).",
  parametros: {
    type: "object",
    properties: {
      semana: {
        type: "string",
        description: "Fecha del lunes de la semana a consultar, formato YYYY-MM-DD. Opcional.",
      },
    },
    additionalProperties: false,
  },
  ejecutar: (input) => {
    anotar(t("Informes semanales de competencia"));
    return leerInformes(input as { semana?: string });
  },
});

/**
 * Base de conocimiento que empuja Hermes (benchmark de precios de
 * competencia, battle cards, scan diario de promociones, playbook de pauta).
 *
 * ABRE VARIOS DOCUMENTOS DE UNA. Antes era un documento por llamada y el
 * indice se pedia aparte, o sea tres saltos para contestar "JETOUR contra
 * CHERY": indice -> benchmark -> promociones. Gemma no los daba: pedia el
 * indice y contestaba "te recomiendo revisar la clave benchmark", con los
 * datos ahi al lado. Ahora el indice ya viaja en el system prompt y esta
 * tool acepta hasta MAX_DOCS claves juntas, asi que el mismo caso se
 * resuelve en UN salto. Menos saltos, menos lugares donde el modelo se
 * baja a mitad de camino.
 *
 * Sigue aceptando 'clave' suelta: el modelo la inventa igual por costumbre
 * del formato viejo, y rechazarsela solo gastaria una iteracion.
 */
async function leerConocimiento(
  input: { clave?: string; claves?: string[] },
  anotar: Anotar,
  t: T
): Promise<string> {
  const pedidas = [
    ...(input.clave ? [input.clave] : []),
    ...(Array.isArray(input.claves) ? input.claves : []),
  ]
    .map((c) => String(c).trim())
    .filter(Boolean);

  try {
    const indice = await getIndiceConocimiento();

    if (!indice.length) {
      return JSON.stringify({
        error: "La base de conocimiento está vacía: Hermes no empujó nada todavía.",
        instruccion:
          "Decí que no hay precios ni promociones cargados. No los estimes.",
      });
    }
    if (!pedidas.length) {
      // Sin claves no hay nada que leer. Se devuelve el indice igual —pero
      // como error, no como paso valido— porque el prompt ya se lo dio y
      // repetir el viaje es justo lo que se quiso eliminar.
      return JSON.stringify({
        error: "Faltó 'claves'. El índice ya está en tu contexto, no hace falta pedirlo.",
        claves_disponibles: indice.map((d) => d.clave),
        instruccion: "Volvé a llamar con claves: ['benchmark','promociones'].",
      });
    }

    const validas = new Set(indice.map((d) => d.clave));
    const desconocidas = pedidas.filter((c) => !validas.has(c));
    const aLeer = pedidas.filter((c) => validas.has(c)).slice(0, MAX_DOCS);

    const documentos = [];
    let presupuesto = MAX_CHARS_TOTAL;
    for (const clave of aLeer) {
      const doc = await getDocumentoConocimiento(clave);
      if (!doc) continue;
      const tope = Math.min(MAX_CHARS_DOC, presupuesto);
      const recortado = doc.contenido.length > tope;
      const contenido = recortado ? doc.contenido.slice(0, tope) : doc.contenido;
      presupuesto -= contenido.length;
      documentos.push({
        clave: doc.clave,
        titulo: doc.titulo,
        fecha_del_dato: doc.fechado_en,
        empujado_por_hermes: doc.actualizado_en,
        origen: doc.origen,
        contenido,
        recortado: recortado
          ? `RECORTADO: se muestran ${tope} caracteres de ${doc.contenido.length}. ` +
            `Si lo que buscabas podría estar en la parte que falta, decilo.`
          : undefined,
      });
      const fecha = doc.fechado_en ? String(doc.fechado_en).slice(0, 10) : null;
      anotar(
        fecha
          ? t("Hermes · {titulo} (dato del {fecha})", { titulo: doc.titulo, fecha })
          : t("Hermes · {titulo}", { titulo: doc.titulo })
      );
    }

    return JSON.stringify({
      documentos,
      claves_inexistentes: desconocidas.length ? desconocidas : undefined,
      ignoradas_por_tope: pedidas.length > MAX_DOCS
        ? `Se piden hasta ${MAX_DOCS} por llamada; pedí el resto en otra.`
        : undefined,
      instruccion:
        "Contestá con estos datos. Si algo que te preguntaron no figura acá, " +
        "decilo explícitamente en vez de mandar al usuario a buscarlo.",
    });
  } catch (e) {
    return JSON.stringify({
      error: `No se pudo leer el conocimiento: ${(e as Error).message}`,
    });
  }
}

const tLeerConocimientoCompetencia = (anotar: Anotar, t: T): HerramientaLocal => ({
  nombre: "leer_conocimiento_competencia",
  descripcion:
    "Abre los documentos de competencia que mantiene Hermes (agente propio) " +
    "y actualiza por cron: benchmark de PRECIOS de la competencia, battle " +
    "cards modelo contra modelo, scan diario de promociones de las webs " +
    "rivales, playbook de pauta y buyer personas. Es la única fuente de " +
    "precios y promociones de la competencia que tenés — CADAM no los trae y " +
    "no hay internet. EL ÍNDICE DE CLAVES YA ESTÁ EN TU SYSTEM PROMPT: no " +
    "la llames vacía para verlo. Pasá 'claves' con los documentos que " +
    "necesites (hasta 3 juntos, ej. ['benchmark','promociones']) y te " +
    "devuelve el contenido completo con su fecha. Citá esa fecha: parte del " +
    "material se releva a mano y puede tener semanas.",
  parametros: {
    type: "object",
    properties: {
      claves: {
        type: "array",
        items: { type: "string" },
        description:
          "Claves a leer, del índice que ya tenés (hasta 3). Ej.: ['benchmark','promociones'].",
      },
      clave: {
        type: "string",
        description: "Una sola clave. Preferí 'claves' para pedir varias de una.",
      },
    },
    additionalProperties: false,
  },
  ejecutar: (input) =>
    leerConocimiento(input as { clave?: string; claves?: string[] }, anotar, t),
});

/**
 * Operacion propia (API de Cars): facturacion y stock de la casa.
 *
 * Va como tool y no dentro de consultar_base porque vive en Postgres, no en
 * la SQLite de CADAM. El modelo tiene que poder cruzar las dos —"facturamos
 * X, se matricularon Y"— y para eso necesita las dos fuentes por separado,
 * con la advertencia de que NO miden lo mismo.
 */
async function leerOperacionPropia(input: { que?: string; anio?: number }): Promise<string> {
  try {
    // Los resúmenes del tablero (06/09/2026): asesores, demanda de Bitrix,
    // pauta de Meta, rivales por clase y pedido de stock. Son los mismos
    // cálculos que muestran /operacion y /mapa (lib/informes/tablero.ts),
    // ya interpretados en código: el modelo cita, no recalcula.
    const anio = input.anio ?? anioActual();
    if (input.que === "asesores") return JSON.stringify(await resumenAsesores(anio));
    if (input.que === "demanda") {
      const d = await resumenDemanda(anio);
      return JSON.stringify(d ?? { aviso: "Bitrix todavía no cargó leads ni negocios en el Advisor." });
    }
    if (input.que === "pauta") {
      const p = await resumenPauta(anio);
      return JSON.stringify(p ?? { aviso: "Meta todavía no cargó pauta en el Advisor." });
    }
    if (input.que === "pedido") return JSON.stringify(await resumenPedido());
    if (input.que === "presupuesto") {
      const pr = await resumenPresupuesto(anio);
      return JSON.stringify(
        pr ?? { aviso: "No hay presupuesto cargado para ese año, o Cars no tiene facturas." }
      );
    }
    if (input.que === "rivales") {
      const cobertura = getCobertura();
      const ultimo = cobertura.matriculacion.ultimo;
      const f = ultimo && ultimo.anio === anio
        ? { anio, mesDesde: 1, mesHasta: ultimo.mes }
        : { anio, mesDesde: 1, mesHasta: 12 };
      return JSON.stringify({ periodoCadam: f, ...(await resumenRivales(f)) });
    }
    const [ventas, stock, sync] = await Promise.all([
      getVentasPropias(),
      getStockPropio(),
      getEstadoSyncPropio(),
    ]);
    const aviso =
      "Cars cuenta FACTURAS (cuándo emitimos la factura); CADAM cuenta " +
      "MATRICULACIONES (cuándo la DNRA registró el vehículo). Son eventos " +
      "distintos y en distinto momento: no los presentes como el mismo dato " +
      "ni restes uno del otro como si la diferencia fuera un error. Acá NO " +
      "hay importes: los que devuelve Cars son inconsistentes y se " +
      "descartaron a propósito — si te preguntan facturación en dinero, " +
      "decí que no está disponible en vez de estimarla.";
    if (input.que === "stock") {
      return JSON.stringify({ stock, sincronizado: sync?.actualizado_en, aviso });
    }
    if (input.que === "ventas") {
      return JSON.stringify({ ventas, sincronizado: sync?.actualizado_en, aviso });
    }
    return JSON.stringify({ ventas, stock, sincronizado: sync?.actualizado_en, aviso });
  } catch (e) {
    return JSON.stringify({
      error: `No se pudo leer la operación propia: ${(e as Error).message}`,
    });
  }
}

const tLeerOperacion = (anotar: Anotar, t: T): HerramientaLocal => ({
  nombre: "leer_operacion_propia",
  descripcion:
    "Datos de la operación de Santa Rosa y del tablero comercial, no de " +
    "CADAM. Elegí QUÉ: 'ventas' (vehículos FACTURADOS por mes/marca/modelo, " +
    "API de Cars), 'presupuesto' (el presupuesto del año por marca, del Excel " +
    "de Finanzas: plan vigente, presupuesto anual, % hecho, cumplimiento y qué " +
    "marcas van atrasadas, más los canales CDE y Wholesale contra su objetivo; " +
    "ya calculado), 'stock' (stock actual por marca/modelo/estado con precio " +
    "de lista en dólares), 'asesores' (ranking retail del año, mayoristas " +
    "aparte, mejor asesor por marca), 'demanda' (leads y negocios de Bitrix " +
    "por marca y modelo: abiertos, convertidos, perdidos y por qué), " +
    "'pauta' (gasto en Meta por marca y pauta por vehículo facturado), " +
    "'rivales' (para cada modelo nuestro: su clase —SUV chico, pick-up " +
    "mediana…—, sus rivales directos con unidades y precio, y si estamos " +
    "caros o baratos contra la clase) y 'pedido' (qué versiones pedir, cuáles " +
    "empujar con promo y qué asesores dejaron de facturar). Ojo: factura no " +
    "es matriculación, y no hay importes de facturación disponibles.",
  parametros: {
    type: "object",
    properties: {
      que: {
        type: "string",
        enum: ["ventas", "stock", "asesores", "demanda", "pauta", "rivales", "pedido", "presupuesto", "todo"],
        description:
          "Qué resumen traer. Acotá siempre: 'todo' devuelve ventas y stock crudos (~1.000 filas).",
      },
      anio: {
        type: "integer",
        description: "Año para asesores, demanda, pauta y rivales. Por defecto, el año en curso.",
      },
    },
    additionalProperties: false,
  },
  ejecutar: (input) => {
    const que = (input as { que?: string }).que ?? "todo";
    anotar(
      que === "demanda" ? t("Bitrix — leads y negocios")
        : que === "pauta" ? t("Meta — pauta por marca · Cars")
        : que === "rivales" ? t("CADAM · Cars · Datacar — rivales por clase")
        : t("Cars (DMS propio) — facturación y stock")
    );
    return leerOperacionPropia(input as { que?: string; anio?: number });
  },
});

const tBuscarEnInternet = (anotar: Anotar, t: T): HerramientaLocal => ({
  nombre: "buscar_en_internet",
  descripcion:
    "Busca en internet (DuckDuckGo). SOLO para lo que no está en las fuentes " +
    "internas: noticias, lanzamientos, precios o datos de otros mercados, " +
    "contexto general. Nunca para cifras del mercado paraguayo, que salen de " +
    "consultar_base. Devuelve título, URL y resumen de hasta 8 resultados; " +
    "si necesitás el contenido, abrí la URL con leer_pagina. Citá siempre la URL.",
  parametros: {
    type: "object",
    properties: {
      consulta: { type: "string", description: "Qué buscar, en pocas palabras (ej. 'lanzamiento BYD Paraguay 2026')." },
    },
    required: ["consulta"],
    additionalProperties: false,
  },
  ejecutar: async (input) => {
    const consulta = String((input as { consulta?: unknown }).consulta ?? "");
    try {
      const resultados = await buscar(consulta);
      anotar(t("Internet (búsqueda en DuckDuckGo)"));
      return JSON.stringify({
        consulta,
        resultados,
        aviso: resultados.length
          ? "Fuente externa: citá la URL y decí que salió de internet."
          : "Sin resultados. Decilo en vez de suponer.",
      });
    } catch (e) {
      return JSON.stringify({ error: `No se pudo buscar: ${(e as Error).message}` });
    }
  },
});

const tLeerPagina = (anotar: Anotar): HerramientaLocal => ({
  nombre: "leer_pagina",
  descripcion:
    "Lee una página de internet y devuelve su texto (recortado a 6.000 " +
    "caracteres). Usala después de buscar_en_internet, con una URL de los " +
    "resultados, cuando el resumen no alcanza para contestar. Citá la URL.",
  parametros: {
    type: "object",
    properties: {
      url: { type: "string", description: "URL completa (https://…)." },
    },
    required: ["url"],
    additionalProperties: false,
  },
  ejecutar: async (input) => {
    const url = String((input as { url?: unknown }).url ?? "");
    try {
      const pagina = await leerPagina(url);
      anotar(`Internet — ${new URL(url).hostname}`);
      return JSON.stringify({ url, ...pagina });
    } catch (e) {
      return JSON.stringify({ error: `No se pudo leer la página: ${(e as Error).message}` });
    }
  },
});

/**
 * Las herramientas, creadas POR PREGUNTA para que el registro de
 * fuentes no se mezcle entre pedidos concurrentes. Con consts de modulo, dos
 * gerentes preguntando a la vez se veian las fuentes del otro.
 */
function crearHerramientas(t: T): {
  herramientas: HerramientaLocal[];
  fuentes: string[];
} {
  const fuentes: string[] = [];
  const anotar: Anotar = (f) => {
    if (!fuentes.includes(f)) fuentes.push(f);
  };
  return {
    herramientas: [
      tConsultarBase(anotar, t),
      tLeerInformeCompetencia(anotar, t),
      tLeerConocimientoCompetencia(anotar, t),
      tLeerOperacion(anotar, t),
      tBuscarEnInternet(anotar, t),
      tLeerPagina(anotar),
    ],
    fuentes,
  };
}

// i18n-ignore-end

interface TurnoCliente {
  role: "user" | "assistant";
  content: string;
}

/** `copiloto` es la pantalla completa; `globito` es el panel flotante, que manda
 *  la pantalla que mira la persona y recibe respuestas mas cortas. */
type Modo = "copiloto" | "globito";

/** Pasos maximos del bucle de herramientas por pregunta. El globito, que tiene
 *  que contestar rapido y corto, se queda con menos. */
const MAX_PASOS = 8;
const MAX_PASOS_GLOBITO = 6;
/** Tope de respuesta (incluye el razonamiento del modelo). */
const MAX_TOKENS = 6000;
const MAX_TOKENS_GLOBITO = 3000;

/** Cuantas preguntas por persona en la ventana. El Copiloto y el globito cuentan
 *  juntos. Con Anthropic cada pregunta cuesta plata: este tope no es para
 *  molestar a quien trabaja, es para que un bucle roto en un navegador no
 *  gaste la cuenta entera. */
const PREGUNTAS_POR_VENTANA = 40;
const VENTANA_MS = 10 * 60_000;
const ESPERA_MS = 2 * 60_000;

/** Quien pregunta, para contar sus preguntas: la persona con cuenta, o la IP si
 *  entro con la clave compartida o el tablero esta abierto. */
async function quienPregunta(request: Request): Promise<string> {
  const clave = process.env.ADVISOR_CLAVE ?? "";
  const jar = await cookies();
  const sesion = clave ? leerSesion(jar.get(NOMBRE_COOKIE)?.value, clave) : null;
  return sesion?.tipo === "usuario" ? `copiloto:usuario:${sesion.id}` : `copiloto:ip:${ipDe(request.headers)}`;
}

/** Que modelo contesta. `COPILOTO_PROVEEDOR` manda ("claude" | "ollama"); sin el,
 *  Claude si hay clave de Anthropic y Gemma si no (un entorno de desarrollo sin
 *  clave sigue andando). */
function proveedorCopiloto(): "claude" | "ollama" {
  const forzado = process.env.COPILOTO_PROVEEDOR?.trim().toLowerCase();
  if (forzado === "ollama") return "ollama";
  if (forzado === "claude" || forzado === "anthropic") return "claude";
  return hayClaveAnthropic() ? "claude" : "ollama";
}

export async function POST(request: Request) {
  // El idioma de quien pregunta (cookie advisor_idioma): lo que se le muestra a la
  // persona (errores, fuentes, el cierre del modelo) sale en su idioma. El prompt y
  // las herramientas siguen en castellano, que es lo que entiende el modelo.
  const i18n = await getI18n();
  const { t } = i18n;
  let turnos: TurnoCliente[];
  let modo: Modo = "copiloto";
  const pantalla: { ruta?: string; titulo?: string } = {};
  try {
    const body = await request.json();
    turnos = (body?.mensajes ?? []) as TurnoCliente[];
    // i18n-ignore (se atrapa en el catch de abajo: la persona ve el mensaje traducido de ahí)
    if (!Array.isArray(turnos) || !turnos.length) throw new Error("vacío");
    if (
      !turnos.every(
        (turno) =>
          (turno.role === "user" || turno.role === "assistant") &&
          typeof turno.content === "string" &&
          turno.content.length > 0 &&
          turno.content.length < 8000
      )
    ) {
      throw new Error("formato");
    }
    // El globito flotante avisa que es el y donde esta la persona; el Copiloto de
    // pantalla completa no manda nada de esto y se comporta como siempre. La ruta
    // solo cuenta si es una ruta de la app (empieza con «/», no con «//»):
    // se usa para ubicar al modelo, nunca se sigue ni se abre.
    if (body?.modo === "globito") modo = "globito";
    const contexto = body?.contexto;
    if (contexto && typeof contexto === "object") {
      if (typeof contexto.ruta === "string" && /^\/(?!\/)/.test(contexto.ruta)) pantalla.ruta = contexto.ruta;
      if (typeof contexto.titulo === "string") pantalla.titulo = contexto.titulo;
    }
  } catch {
    return NextResponse.json(
      { error: t("Cuerpo inválido: se espera { mensajes: [{role, content}] }.") },
      { status: 400 }
    );
  }

  // El freno va ANTES de gastar nada: ni el indice de Hermes, ni el modelo.
  const quien = await quienPregunta(request);
  const espera = bloqueadoPor(quien);
  if (espera) {
    return NextResponse.json(
      { error: t("Hiciste muchas preguntas seguidas. Esperá {segundos} segundos y seguí.", { segundos: espera }) },
      { status: 429, headers: { "Retry-After": String(espera) } }
    );
  }
  anotarFallo(quien, { max: PREGUNTAS_POR_VENTANA, esperaMs: ESPERA_MS, ventanaMs: VENTANA_MS });

  try {
    // El indice de Hermes VIAJA EN EL PROMPT (ver copiloto-contexto.ts): sin
    // eso el modelo gasta un salto en descubrir que documentos existen, y ahi
    // es donde se bajaba. Si Postgres no contesta se sigue igual, con el
    // indice vacio: el prompt lo declara vacio y el modelo dice que no hay
    // precios cargados, que es mejor que quedarse sin Copiloto entero.
    let conocimiento: Awaited<ReturnType<typeof getIndiceConocimiento>> = [];
    try {
      conocimiento = await getIndiceConocimiento();
    } catch (e) {
      console.error("Copiloto: no se pudo leer el índice de Hermes:", e);
    }

    const { herramientas, fuentes } = crearHerramientas(t);
    // `conWeb: true` desde el 15/09/2026: buscar_en_internet y leer_pagina son
    // herramientas locales (no las de Anthropic), asi que el prompt puede
    // prometerlas. Con el tablero en ingles, el prompt termina con la orden de
    // contestar en ingles.
    const system = armarSystemPrompt({ conWeb: true, conocimiento, i18n });
    // Lo que cambia con cada pedido (pantalla, formato breve) va aparte del
    // prompt base: ver armarBloquePantalla.
    const extra = armarBloquePantalla({
      ruta: pantalla.ruta,
      titulo: pantalla.titulo,
      breve: modo === "globito",
      idioma: i18n.idioma,
    });
    const historial = turnos.slice(-MAX_TURNOS);
    const globito = modo === "globito";
    const inicio = Date.now();

    if (proveedorCopiloto() === "claude") {
      const r = await responderConClaude({
        system,
        extra,
        turnos: historial,
        herramientas,
        t,
        maxTokens: globito ? MAX_TOKENS_GLOBITO : MAX_TOKENS,
        maxIteraciones: globito ? MAX_PASOS_GLOBITO : MAX_PASOS,
      });
      // El costo de cada pregunta queda en el log del contenedor: cuantos
      // tokens y cuanto salio de la cache (que se paga a una fraccion).
      console.info("Copiloto/claude", JSON.stringify({
        modelo: MODELO_CLAUDE, modo, ms: Date.now() - inicio, ...r.uso,
        herramientas: [...new Set(r.herramientasUsadas)],
      }));
      return NextResponse.json({
        respuesta: r.respuesta,
        // De donde salio. Se muestra debajo de la respuesta: una cifra sin
        // procedencia no sirve para decidir, y el que pregunta no tiene forma
        // de saber si el modelo miro los datos o los invento.
        fuentes,
        truncada: r.truncada,
        modelo: MODELO_CLAUDE,
      });
    }

    const r = await responderConGemma({
      system: extra ? `${system}\n\n${extra}` : system,
      turnos: historial,
      herramientas,
      t,
    });
    return NextResponse.json({
      respuesta: r.respuesta,
      fuentes,
      truncada: r.truncada,
      modelo: modeloCopiloto(),
    });
  } catch (e) {
    // Un error de la API de Anthropic ya viene convertido en algo que se le
    // puede mostrar a la persona (claude.ts), con el HTTP que corresponde.
    if (e instanceof ErrorModelo) {
      return NextResponse.json({ error: e.message }, { status: e.estado });
    }
    console.error("POST /api/copiloto:", e);
    return NextResponse.json(
      { error: t("El copiloto falló: {mensaje}", { mensaje: (e as Error).message }) },
      { status: 500 }
    );
  }
}
