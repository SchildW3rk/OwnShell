interface ProjectFilePathProps {
  path: string;
  originalPath?: string | null;
}

export function ProjectFilePath({ path, originalPath }: ProjectFilePathProps) {
  const slash = path.lastIndexOf('/');
  const prefix = originalPath ? `${originalPath} → ` : '';
  return (
    <span
      className="flex min-w-0 flex-1 items-baseline font-mono text-xs"
      title={prefix + path}
      translate="no"
    >
      {(prefix || slash >= 0) && (
        <span className="min-w-0 truncate text-muted-foreground" dir="rtl">
          <bdi dir="ltr">{prefix + path.slice(0, slash + 1)}</bdi>
        </span>
      )}
      <span className="max-w-[75%] shrink-0 truncate font-medium text-foreground">
        {path.slice(slash + 1)}
      </span>
    </span>
  );
}
