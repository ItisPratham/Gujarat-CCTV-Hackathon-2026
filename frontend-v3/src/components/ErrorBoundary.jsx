import { Component } from "react";

// A render error in one view must not blank the whole console: the rail,
// status strip and alert polling keep working and the operator gets a way
// back. Class component because React only exposes error boundaries there.
export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("View failed to render", error, info.componentStack);
  }

  componentDidUpdate(prevProps) {
    // Navigating to another view clears the failure; the key is the path.
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <section className="view-error" role="alert">
        <h2>This view stopped working</h2>
        <p className="hint">{String(this.state.error?.message || this.state.error)}</p>
        <button className="secondary" onClick={() => this.setState({ error: null })}>Try again</button>
      </section>
    );
  }
}
