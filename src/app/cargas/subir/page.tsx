import { cookies } from "next/headers";
import { NotaDato, PageHeader } from "@/components/dashboard/page-header";
import { Pagina } from "@/components/movimiento/pagina";
import { SubirCadam } from "@/components/cargas/subir-cadam";
import { leerSesion, NOMBRE_COOKIE } from "@/lib/auth/sesion";
import { getCobertura } from "@/lib/cadam/mercado";
import { latidoProcesador, listarLotes } from "@/lib/cargas/almacen";
import { dirCargas, esAdminAlDia } from "@/lib/cargas/puerta";
import { getI18n } from "@/lib/i18n/servidor";

/**
 * Cargar un mes de CADAM desde la web (29/11/2026, pedido de Croman para que
 * Angel Miño pueda subir los datos). Solo administradores (proxy.ts) con cuenta
 * propia: quién publica queda registrado. La app guarda; procesa el servidor.
 */
export const dynamic = "force-dynamic";

export default async function SubirCadamPage() {
  const { t, fmt } = await getI18n();
  const clave = process.env.ADVISOR_CLAVE;
  const sesion = clave ? leerSesion((await cookies()).get(NOMBRE_COOKIE)?.value, clave) : null;
  // La lista de cargas lleva nombres y correos: se comprueba la cuenta acá, no solo en el marco.
  const conCuenta = sesion?.tipo === "usuario" && sesion.rol === "admin" && (await esAdminAlDia(sesion.id, sesion.version));
  const cobertura = getCobertura();
  const [lotes, latido] = conCuenta
    ? await Promise.all([listarLotes(dirCargas(), 10).catch(() => []), latidoProcesador(dirCargas()).catch(() => null)])
    : [[], null];

  return (
    <Pagina>
      <PageHeader
        titulo={t("Subir archivos de CADAM")}
        descripcion={t("Subí los Excel del mes. Antes de publicar ves qué cambia.")}
        fuente={t("Publicado hoy: {cortes}.", { cortes: fmt.etiquetaCortes(cobertura) })}
      />
      {conCuenta ? (
        <SubirCadam lotesIniciales={lotes} latidoInicial={latido} />
      ) : (
        <NotaDato>
          {t("Para cargar datos entrá con tu cuenta: el acceso de emergencia no deja registro de quién publica.")}
        </NotaDato>
      )}
    </Pagina>
  );
}
