/**
 * The heading block every view opens with.
 *
 * Shared rather than repeated so the title, the one-line explanation of
 * what the view is showing, and the view-level actions land in the same
 * place on every route -- an operator switching views should not have to
 * re-find the controls. The `<h1>` also gives each route a real document
 * heading, which the old console had nowhere outside the app title.
 */
export default function PageHead({ title, subtitle, actions }) {
  return (
    <div className="page-head">
      <div className="page-head-text">
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="toolbar-group">{actions}</div>}
    </div>
  );
}
