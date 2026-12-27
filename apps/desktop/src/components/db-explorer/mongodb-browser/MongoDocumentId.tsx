export function MongoDocumentId({ id }: { id: string }) {
  return (
    <span className="flex min-w-0 font-mono text-xs text-primary" title={id}>
      <span className="truncate">{id.slice(0, -6)}</span>
      <span className="shrink-0">{id.slice(-6)}</span>
    </span>
  );
}
