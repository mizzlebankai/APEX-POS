import type { ReactNode } from "react";

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="welcome-row page-header">
      <div>
        <h1>{title}</h1>
        <p className="welcome-subtitle">{description}</p>
      </div>
      {actions}
    </header>
  );
}
