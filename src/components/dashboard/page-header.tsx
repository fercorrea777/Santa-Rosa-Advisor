export function PageHeader({
  titulo,
  descripcion,
  fuente,
  acciones,
}: {
  titulo: string;
  descripcion?: string;
  fuente?: string;
  /** Lo que se puede HACER en la pantalla, arriba a la derecha (debajo del título en el celular). */
  acciones?: React.ReactNode;
}) {
  return (
    // Lenguaje bento: título grande en caja alta/baja (no versalitas de
    // instrumento), descripción al lado del peso, fuente como pill suave.
    <header className="flex flex-col gap-1.5 pb-1">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <h1 className="text-3xl font-bold tracking-[-0.015em] text-balance">
          {titulo}
        </h1>
        {acciones && <div className="flex flex-wrap items-center gap-2">{acciones}</div>}
      </div>
      {descripcion && (
        <p className="max-w-[75ch] text-sm text-muted-foreground text-pretty">
          {descripcion}
        </p>
      )}
      {fuente && (
        // rounded-xl y no full: en el celular la fuente del Copiloto baja a
        // cuatro líneas y una píldora de verdad se vuelve una mancha.
        <p className="w-fit rounded-xl bg-card px-3 py-1 font-mono text-[11px] uppercase leading-relaxed tracking-wide text-muted-foreground shadow-[var(--card-shadow)]">
          {fuente}
        </p>
      )}
    </header>
  );
}

// La nota vive en su propio archivo (es de cliente: se pliega).
export { NotaDato } from "./nota-dato";
