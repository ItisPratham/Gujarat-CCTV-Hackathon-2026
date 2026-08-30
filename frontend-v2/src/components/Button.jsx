import { forwardRef } from "react";

/**
 * The console's one button.
 *
 * It exists mainly to make `busy` a first-class state. Every action here
 * hits a network that is slow enough to notice (the sandbox gateway, the
 * analytics supervisor), and the old console gave a click no answer at all
 * until the response came back -- which is precisely how an operator ends
 * up pressing a switch twice and racing two requests against each other.
 *
 * `busy` keeps the label in place and overlays a spinner, so the button
 * never changes width mid-press, and blocks pointer events without setting
 * `disabled` -- a disabled control drops out of the tab order, and losing
 * focus because the thing you just activated is working is disorienting.
 */
const Button = forwardRef(function Button(
  {
    variant = "secondary",
    size,
    busy = false,
    disabled = false,
    icon: Icon,
    iconRight = false,
    className = "",
    children,
    type = "button",
    ...rest
  },
  ref,
) {
  const classes = [
    "btn",
    `btn-${variant}`,
    size ? `btn-${size}` : "",
    children == null ? "btn-icon" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      data-busy={busy || undefined}
      disabled={disabled}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy && <span className="btn-spinner" aria-hidden="true" />}
      {Icon && !iconRight && <Icon size={15} strokeWidth={2} aria-hidden="true" />}
      {children != null && <span className="btn-label">{children}</span>}
      {Icon && iconRight && <Icon size={15} strokeWidth={2} aria-hidden="true" />}
    </button>
  );
});

export default Button;
