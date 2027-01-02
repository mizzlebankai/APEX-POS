import { useEffect, useId, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from "react";
import { BootstrapIcon, type BootstrapIconName } from "./BootstrapIcon";

type ButtonVariant = "filled" | "tonal" | "outlined" | "text";
type Tone = "primary" | "secondary" | "tertiary" | "error" | "neutral";

export function Card({
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return <div className={`m3-card ${className}`.trim()} {...props} />;
}

export function Button({
  variant = "filled",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return (
    <button
      className={`m3-button m3-button-${variant} ${className}`.trim()}
      {...props}
    />
  );
}

export function Chip({
  children,
  icon,
  tone = "neutral",
  className = "",
  ...props
}: HTMLAttributes<HTMLSpanElement> & {
  children: ReactNode;
  icon?: BootstrapIconName;
  tone?: Tone;
}) {
  return (
    <span className={`m3-chip m3-tone-${tone} ${className}`.trim()} {...props}>
      {icon && <BootstrapIcon name={icon} />}
      {children}
    </span>
  );
}

export function Badge({
  children,
  icon,
  tone = "neutral",
  className = "",
  ...props
}: HTMLAttributes<HTMLSpanElement> & {
  children: ReactNode;
  icon?: BootstrapIconName;
  tone?: Tone;
}) {
  return (
    <span className={`m3-badge m3-tone-${tone} ${className}`.trim()} {...props}>
      {icon && <BootstrapIcon name={icon} />}
      {children}
    </span>
  );
}

export type SegmentOption<T extends string> = {
  value: T;
  label: ReactNode;
  icon?: BootstrapIconName;
  disabled?: boolean;
};

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  className = "",
}: {
  label: string;
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div aria-label={label} className={`m3-segmented ${className}`.trim()} role="group">
      {options.map((option) => (
        <button
          aria-pressed={value === option.value}
          className={`m3-segment ${value === option.value ? "m3-segment-active" : ""}`}
          disabled={option.disabled}
          key={option.value}
          onClick={() => onChange(option.value)}
          type="button"
        >
          {option.icon && <BootstrapIcon name={option.icon} />}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function KpiCard({
  label,
  value,
  icon,
  tone = "primary",
  helper,
  className = "",
}: {
  label: string;
  value: ReactNode;
  icon: BootstrapIconName;
  tone?: Tone;
  helper?: ReactNode;
  className?: string;
}) {
  return (
    <Card className={`m3-kpi m3-tone-${tone} ${className}`.trim()}>
      <span className="m3-kpi-icon"><BootstrapIcon name={icon} /></span>
      <span className="m3-kpi-label">{label}</span>
      <strong className="m3-kpi-value">{value}</strong>
      {helper && <span className="m3-kpi-helper">{helper}</span>}
    </Card>
  );
}

export function Drawer({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current
      ?.querySelector<HTMLButtonElement>(".m3-drawer-close")
      ?.focus();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;

      const focusable = Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>(
          "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])",
        ) ?? [],
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="m3-drawer-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="m3-drawer"
        ref={panelRef}
        role="dialog"
      >
        <header className="m3-drawer-header">
          <h2 id={titleId}>{title}</h2>
          <Button
            aria-label={`Close ${title}`}
            className="m3-drawer-close"
            onClick={onClose}
            type="button"
            variant="text"
          >
            <BootstrapIcon name="remove" />
          </Button>
        </header>
        {children}
      </section>
    </div>
  );
}
