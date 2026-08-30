import { Inbox } from "lucide-react";

/**
 * An empty view has to answer two questions -- why is there nothing here,
 * and what would put something here. Returning bare text answers neither,
 * and on a monitoring console "nothing here" is genuinely ambiguous: it can
 * mean the system is healthy (no open alerts) or that it is not running at
 * all (no analytics started). The `action` slot is where that distinction
 * gets resolved.
 */
export default function EmptyState({ icon: Icon = Inbox, title, children, action }) {
  return (
    <div className="empty-state">
      <div className="empty-state-icon" aria-hidden="true">
        <Icon size={22} strokeWidth={1.6} />
      </div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
