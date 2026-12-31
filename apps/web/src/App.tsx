import { useState } from "react";
import { AuthBootstrap } from "./auth/AuthBootstrap";
import { supabaseConfiguration } from "./lib/supabase";

type IconName =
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
  | "menu";

function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, React.ReactNode> = {
    overview: <><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="3" width="7" height="7" rx="2" /><rect x="3" y="14" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /></>,
    checkout: <><path d="M3 4h2l2.2 11.1a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 1.9-1.4L22 8H6" /><circle cx="10" cy="20" r="1" /><circle cx="18" cy="20" r="1" /></>,
    sales: <><path d="M4 19V5" /><path d="M4 19h17" /><path d="m7 15 4-4 3 2 6-7" /></>,
    products: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5" /><path d="m3 16 9 5 9-5" /><path d="M12 13v8" /></>,
    stock: <><path d="M4 5.5 12 2l8 3.5v13L12 22l-8-3.5v-13Z" /><path d="m4.5 6 7.5 3.5L19.5 6M12 9.5V21" /></>,
    purchases: <><path d="M4 4h16v16H4z" /><path d="M8 8h8M8 12h8M8 16h4" /><path d="M17 3v3" /></>,
    customers: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-1a6 6 0 0 1 12 0v1" /><path d="M16 5.2a3 3 0 0 1 0 5.6M18 14a5 5 0 0 1 3 4.6V20" /></>,
    finance: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M3 10h18" /><path d="M7 15h4" /></>,
    reports: <><path d="M5 3h10l4 4v14H5z" /><path d="M14 3v5h5M8 12h8M8 16h8" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.7 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.7-1l-1.7.7-1.4-2.4L7.3 15a8 8 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.7-1L11 7.4h2.8l.3 1.8a8 8 0 0 1 1.7 1l1.7-.7 1.4 2.4-1.4 1.1a8 8 0 0 1-.1 2Z" /></>,
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></>,
    chevron: <path d="m7 10 5 5 5-5" />,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    arrow: <><path d="M7 17 17 7M7 7h10v10" /></>,
    more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    warning: <><path d="m12 3 10 18H2L12 3Z" /><path d="M12 9v4M12 17h.01" /></>,
    wifi: <><path d="M5 12.5a11 11 0 0 1 14 0M8 16a6.5 6.5 0 0 1 8 0M11 19.5a2 2 0 0 1 2 0" /><path d="m3 3 18 18" /></>,
    menu: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
  };

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  );
}

const navigation: { label: string; icon: IconName; group: string }[] = [
  { label: "Overview", icon: "overview", group: "Workspace" },
  { label: "Point of sale", icon: "checkout", group: "Workspace" },
  { label: "Sales history", icon: "sales", group: "Workspace" },
  { label: "Products", icon: "products", group: "Catalog" },
  { label: "Inventory", icon: "stock", group: "Catalog" },
  { label: "Purchases", icon: "purchases", group: "Catalog" },
  { label: "Customers", icon: "customers", group: "Business" },
  { label: "Finance", icon: "finance", group: "Business" },
  { label: "Reports", icon: "reports", group: "Business" },
];

const transactions = [
  { ref: "AP-2048", customer: "Walk-in customer", time: "10:42 AM", method: "Cash", amount: "GH₵ 248.00", state: "Completed", initials: "W", tone: "blue" },
  { ref: "AP-2047", customer: "Ama Mensah", time: "10:18 AM", method: "Mobile Money", amount: "GH₵ 1,120.50", state: "Completed", initials: "AM", tone: "amber" },
  { ref: "AP-2046", customer: "Walk-in customer", time: "9:56 AM", method: "Cash", amount: "GH₵ 86.00", state: "Completed", initials: "W", tone: "green" },
  { ref: "AP-2045", customer: "Kofi Owusu", time: "9:33 AM", method: "Transfer", amount: "GH₵ 760.00", state: "Pending", initials: "KO", tone: "violet" },
];

function DashboardPreview() {
  const [activePage, setActivePage] = useState("Overview");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const dateLabel = new Intl.DateTimeFormat("en", {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date());

  function navigate(label: string) {
    setActivePage(label);
    setMobileNavOpen(false);
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <div className="brand-lockup">
          <img src="/assets/Apex%20Labs%20Logo.jpeg" alt="APEX Labs" />
          <span className="brand-product">POINT OF SALE</span>
        </div>

        <div className="business-switcher">
          <div className="business-avatar">A</div>
          <div className="business-meta">
            <span className="eyebrow">BUSINESS</span>
            <strong>Apex Market</strong>
          </div>
          <Icon name="chevron" size={18} />
        </div>

        <nav className="primary-nav" aria-label="Main navigation">
          {["Workspace", "Catalog", "Business"].map((group) => (
            <div className="nav-group" key={group}>
              <span className="nav-group-label">{group}</span>
              {navigation
                .filter((item) => item.group === group)
                .map((item) => (
                  <button
                    className={`nav-item ${activePage === item.label ? "nav-item-active" : ""}`}
                    key={item.label}
                    onClick={() => navigate(item.label)}
                    aria-current={activePage === item.label ? "page" : undefined}
                  >
                    <Icon name={item.icon} size={19} />
                    <span>{item.label}</span>
                    {item.label === "Point of sale" && <kbd>Alt 1</kbd>}
                  </button>
                ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="sync-card">
            <div className="sync-indicator"><span /></div>
            <div>
              <strong>Preview workspace</strong>
              <span>No live data connected</span>
            </div>
            <Icon name="arrow" size={16} />
          </div>
          <button className="nav-item settings-link" onClick={() => navigate("Settings")}>
            <Icon name="settings" size={19} />
            <span>Settings</span>
          </button>
          <div className="user-profile">
            <div className="user-avatar">JM</div>
            <div className="user-meta"><strong>Jordan Mensah</strong><span>Administrator</span></div>
            <Icon name="more" size={19} />
          </div>
        </div>
      </aside>

      {mobileNavOpen && <button className="scrim" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}

      <main className="main-content">
        <header className="topbar">
          <button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMobileNavOpen(true)}>
            <Icon name="menu" />
          </button>
          <div className="breadcrumb"><span>Workspace</span><span className="breadcrumb-slash">/</span><strong>{activePage}</strong></div>
          <div className="topbar-actions">
            <button className="search-control"><Icon name="search" size={18} /><span>Search anything</span><kbd>⌘ K</kbd></button>
            <div className="online-status preview-status"><span className="status-dot" /> Preview data</div>
            <button className="icon-button notification-button" aria-label="Notifications"><span className="notification-dot" />●</button>
          </div>
        </header>

        <div className={`page-content ${activePage !== "Overview" ? "module-preview" : ""}`}>
          <section className="welcome-row">
            <div>
              <div className="date-line"><span className="date-spark">✳</span>{dateLabel} <span className="date-separator">·</span> Accra, Ghana</div>
              <h1>{activePage === "Overview" ? <>Good morning, Jordan<span className="wave">✦</span></> : activePage}</h1>
              <p className="welcome-subtitle">{activePage === "Overview" ? "Here’s what’s happening with your business today." : `${activePage} at Apex Market · Accra Central`}</p>
            </div>
            <button className="primary-button" onClick={() => navigate("Point of sale")}>
              <Icon name="plus" size={19} /> New sale
            </button>
          </section>

          {activePage !== "Overview" && (
            <section className="module-placeholder">
              <div className="placeholder-mark"><Icon name="products" size={23} /></div>
              <div className="card-kicker">FOUNDATION IN PROGRESS</div>
              <h2>{activePage} is planned, not connected yet</h2>
              <p>This build establishes the APEX POS visual foundation. Business workflows will be added against the approved milestones and acceptance gates in <code>plan.md</code>.</p>
              <button className="outline-button" onClick={() => navigate("Overview")}>Back to overview <Icon name="arrow" size={15} /></button>
            </section>
          )}

          <section className="snapshot-bar" aria-label="Business context">
            <div className="snapshot-main"><div className="branch-mark">AC</div><div><span className="eyebrow">ACTIVE BRANCH</span><strong>Accra Central</strong></div><Icon name="chevron" size={17} /></div>
            <div className="snapshot-divider" />
            <div className="snapshot-detail"><span className="eyebrow">TODAY’S HOURS</span><strong>8:00 AM — 8:00 PM</strong></div>
            <div className="snapshot-divider snapshot-hide-mobile" />
            <div className="snapshot-detail snapshot-hide-mobile"><span className="eyebrow">SAMPLE SESSION</span><strong><span className="session-dot" />Preview · Till 01</strong></div>
            <button className="snapshot-action"><Icon name="arrow" size={16} /> View branch</button>
          </section>

          <section className="metrics-grid" aria-label="Today's business metrics">
            <article className="metric-card metric-primary">
              <div className="metric-topline"><span className="metric-label">Today’s sales</span><span className="metric-icon metric-icon-blue"><Icon name="sales" size={19} /></span></div>
              <div className="metric-value">GH₵ 8,420<span className="decimal">.50</span></div>
              <div className="metric-footer"><span className="trend-positive"><Icon name="arrow" size={14} /> 12.8%</span><span>vs. yesterday</span><span className="metric-period">Today <Icon name="chevron" size={15} /></span></div>
              <div className="metric-decoration decoration-one" /><div className="metric-decoration decoration-two" />
            </article>
            <article className="metric-card">
              <div className="metric-topline"><span className="metric-label">Transactions</span><span className="metric-icon metric-icon-lilac"><Icon name="checkout" size={19} /></span></div>
              <div className="metric-value">64</div>
              <div className="metric-footer"><span className="trend-positive"><Icon name="arrow" size={14} /> 8.2%</span><span>vs. yesterday</span><span className="mini-bars" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /></span></div>
            </article>
            <article className="metric-card">
              <div className="metric-topline"><span className="metric-label">Avg. order value</span><span className="metric-icon metric-icon-amber"><Icon name="finance" size={19} /></span></div>
              <div className="metric-value">GH₵ 131<span className="decimal">.57</span></div>
              <div className="metric-footer"><span className="trend-positive"><Icon name="arrow" size={14} /> 3.4%</span><span>vs. yesterday</span><span className="metric-spark" aria-hidden="true">⌁</span></div>
            </article>
            <article className="metric-card">
              <div className="metric-topline"><span className="metric-label">Items to restock</span><span className="metric-icon metric-icon-coral"><Icon name="warning" size={19} /></span></div>
              <div className="metric-value">08 <span className="metric-unit">products</span></div>
              <div className="metric-footer"><span className="attention-label">Needs attention</span><span>at this branch</span><button className="metric-link" onClick={() => navigate("Inventory")}>Review <Icon name="arrow" size={14} /></button></div>
            </article>
          </section>

          <section className="insights-grid">
            <article className="surface-card sales-card">
              <div className="card-header">
                <div><div className="card-kicker"><span className="kicker-icon">↗</span> SAMPLE SALES OVERVIEW</div><h2>Revenue over time</h2><p className="card-description">Illustrative sales performance for the dashboard preview.</p></div>
                <button className="select-button">Today <Icon name="chevron" size={16} /></button>
              </div>
              <div className="chart-legend"><span><i className="legend-dot legend-blue" /> This week</span><span><i className="legend-dot legend-amber" /> Last week</span></div>
              <div className="chart-wrap">
                <div className="chart-y-labels"><span>GH₵ 10k</span><span>GH₵ 7.5k</span><span>GH₵ 5k</span><span>GH₵ 2.5k</span><span>GH₵ 0</span></div>
                <div className="chart-plot">
                  <div className="chart-grid-lines"><i /><i /><i /><i /><i /></div>
                  <svg className="revenue-chart" viewBox="0 0 720 205" preserveAspectRatio="none" role="img" aria-label="Revenue trend line chart">
                    <defs><linearGradient id="salesFill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#0F6CBD" stopOpacity=".22" /><stop offset="100%" stopColor="#0F6CBD" stopOpacity="0" /></linearGradient></defs>
                    <path d="M0 164 C35 154 45 131 80 140 S130 169 165 130 S215 114 245 126 S295 95 330 103 S380 133 410 96 S460 71 495 88 S545 102 575 60 S625 68 660 38 S700 28 720 18 L720 205 L0 205Z" fill="url(#salesFill)" />
                    <path d="M0 164 C35 154 45 131 80 140 S130 169 165 130 S215 114 245 126 S295 95 330 103 S380 133 410 96 S460 71 495 88 S545 102 575 60 S625 68 660 38 S700 28 720 18" fill="none" stroke="#0F6CBD" strokeWidth="3.5" vectorEffect="non-scaling-stroke" />
                    <path d="M0 182 C35 174 45 167 80 170 S130 151 165 165 S215 149 245 157 S295 137 330 145 S380 157 410 134 S460 122 495 138 S545 126 575 111 S625 125 660 98 S700 91 720 83" fill="none" stroke="#F59E0B" strokeWidth="2" strokeDasharray="5 6" vectorEffect="non-scaling-stroke" opacity=".8" />
                    <circle cx="575" cy="60" r="5" fill="#fff" stroke="#0F6CBD" strokeWidth="3" vectorEffect="non-scaling-stroke" />
                  </svg>
                  <div className="chart-x-labels"><span>8 AM</span><span>10 AM</span><span>12 PM</span><span>2 PM</span><span>4 PM</span><span>6 PM</span><span>8 PM</span></div>
                </div>
              </div>
              <div className="chart-summary"><div><span className="summary-icon">✳</span><span>Peak sales hour</span><strong>2:00 PM – 3:00 PM</strong></div><div className="chart-summary-divider" /><div><span className="summary-icon summary-icon-amber">↗</span><span>Best hour revenue</span><strong>GH₵ 1,842.00</strong></div><button className="text-button" onClick={() => navigate("Reports")}>Full report <Icon name="arrow" size={15} /></button></div>
            </article>

            <article className="surface-card attention-card">
              <div className="card-header compact-header"><div><div className="card-kicker"><span className="kicker-icon kicker-amber">✳</span> NEEDS YOUR ATTENTION</div><h2>Stay on top of things</h2></div><button className="icon-button quiet-icon" aria-label="More attention options"><Icon name="more" /></button></div>
              <div className="attention-list">
                <button className="attention-item" onClick={() => navigate("Inventory")}><span className="attention-icon attention-stock"><Icon name="products" size={19} /></span><span className="attention-copy"><strong>Low stock items</strong><small>Reorder before you run out</small></span><span className="attention-count count-orange">8</span><Icon name="chevron" size={17} /></button>
                <button className="attention-item" onClick={() => navigate("Finance")}><span className="attention-icon attention-payment"><Icon name="finance" size={19} /></span><span className="attention-copy"><strong>Payment follow-up</strong><small>Mobile Money verification</small></span><span className="attention-count count-blue">2</span><Icon name="chevron" size={17} /></button>
                <button className="attention-item" onClick={() => navigate("Sales history")}><span className="attention-icon attention-cash"><Icon name="clock" size={19} /></span><span className="attention-copy"><strong>Cash session</strong><small>Reconcile before closing</small></span><span className="attention-pill">Open</span><Icon name="chevron" size={17} /></button>
              </div>
              <button className="attention-footer" onClick={() => navigate("Reports")}>See all activity <Icon name="arrow" size={15} /></button>
            </article>
          </section>

          <section className="surface-card transactions-card">
            <div className="card-header transaction-header">
              <div><div className="card-kicker"><span className="kicker-icon kicker-violet">↗</span> SAMPLE ACTIVITY</div><h2>Recent transactions</h2><p className="card-description">Illustrative records; no live business data is connected.</p></div>
              <button className="outline-button" onClick={() => navigate("Sales history")}>View all sales <Icon name="arrow" size={15} /></button>
            </div>
            <div className="table-scroll">
              <table>
                <thead><tr><th>REFERENCE</th><th>CUSTOMER</th><th>TIME</th><th>PAYMENT</th><th>STATUS</th><th className="amount-cell">AMOUNT</th><th /></tr></thead>
                <tbody>{transactions.map((transaction) => <tr key={transaction.ref}>
                  <td className="reference-cell">{transaction.ref}</td>
                  <td><span className="customer-cell"><span className={`customer-avatar avatar-${transaction.tone}`}>{transaction.initials}</span>{transaction.customer}</span></td>
                  <td className="time-cell">{transaction.time}</td>
                  <td>{transaction.method}</td>
                  <td><span className={`transaction-status ${transaction.state === "Pending" ? "status-pending" : ""}`}><i />{transaction.state}</span></td>
                  <td className="amount-cell">{transaction.amount}</td>
                  <td><button className="row-more" aria-label={`More options for ${transaction.ref}`}><Icon name="more" size={18} /></button></td>
                </tr>)}</tbody>
              </table>
            </div>
          </section>

          <footer className="page-footer"><span>APEX POS <i /> Simple, clear business control.</span><span><Icon name="wifi" size={15} /> Sample data · no live sync</span></footer>
        </div>
      </main>
    </div>
  );
}

function App() {
  if (!supabaseConfiguration) {
    return <DashboardPreview />;
  }

  return <AuthBootstrap />;
}

export default App;
