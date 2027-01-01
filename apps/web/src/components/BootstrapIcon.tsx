export type BootstrapIconName =
  | "overview"
  | "checkout"
  | "sales"
  | "products"
  | "stock"
  | "purchases"
  | "customers"
  | "finance"
  | "reports"
  | "settings"
  | "search"
  | "chevron"
  | "plus"
  | "arrow"
  | "more"
  | "clock"
  | "warning"
  | "wifi"
  | "wifi-off"
  | "menu"
  | "bell"
  | "sync"
  | "rocket"
  | "signout"
  | "scan"
  | "cash"
  | "mobile-money"
  | "split"
  | "minus"
  | "remove";

const iconClasses: Record<BootstrapIconName, string> = {
  overview: "bi-grid-1x2-fill",
  checkout: "bi-cart3",
  sales: "bi-graph-up-arrow",
  products: "bi-box-seam",
  stock: "bi-boxes",
  purchases: "bi-bag-check",
  customers: "bi-people",
  finance: "bi-credit-card-2-front",
  reports: "bi-file-earmark-bar-graph",
  settings: "bi-gear",
  search: "bi-search",
  chevron: "bi-chevron-down",
  plus: "bi-plus-lg",
  arrow: "bi-arrow-up-right",
  more: "bi-three-dots",
  clock: "bi-clock",
  warning: "bi-exclamation-triangle",
  wifi: "bi-wifi",
  "wifi-off": "bi-wifi-off",
  menu: "bi-list",
  bell: "bi-bell",
  sync: "bi-arrow-repeat",
  rocket: "bi-rocket-takeoff",
  signout: "bi-box-arrow-right",
  scan: "bi-upc-scan",
  cash: "bi-cash-stack",
  "mobile-money": "bi-phone",
  split: "bi-arrow-left-right",
  minus: "bi-dash-lg",
  remove: "bi-x-lg",
};

export function BootstrapIcon({
  name,
  className = "",
  size,
}: {
  name: BootstrapIconName;
  className?: string;
  size?: number;
}) {
  return (
    <i
      aria-hidden="true"
      className={`bootstrap-icon bi ${iconClasses[name]} ${className}`.trim()}
      style={size ? { fontSize: size } : undefined}
    />
  );
}
