import React, { Component, Suspense } from "react";

class PageError extends Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <div role="alert" className="card" style={{ padding: "1.5rem" }}>
          <h2>Unable to open this page</h2>
          <p>Check your connection, then reload to get the latest version.</p>
          <button
            className="btn btn-primary"
            style={{ minHeight: 48 }}
            onClick={() => window.location.reload()}
          >
            Reload page
          </button>
        </div>
      );
    return this.props.children;
  }
}

export default function PageLoader({ children }) {
  return (
    <PageError>
      <Suspense
        fallback={
          <div
            role="status"
            style={{ padding: "1.5rem", color: "var(--text-primary)" }}
          >
            Opening page…
          </div>
        }
      >
        {children}
      </Suspense>
    </PageError>
  );
}
