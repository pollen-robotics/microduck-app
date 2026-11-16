/**
 * What a screen shows instead of a blank window when it throws while
 * rendering.
 *
 * React unmounts the whole tree on an uncaught render error, which on a phone
 * is an empty screen with no way out but killing the app. This keeps the
 * error on screen — the sentence somebody can send — and a way back.
 */

import { Component, type ReactNode } from 'react';

type Props = { children: ReactNode; onBack: () => void };
type State = { error: Error | null };

export default class Fallback extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="hero">
        <h1>Something went wrong</h1>
        <p className="sub">This screen could not be drawn. The robot is not affected.</p>
        <pre className="error-detail">{String(this.state.error.message || this.state.error)}</pre>
        <button
          onClick={() => {
            this.setState({ error: null });
            this.props.onBack();
          }}
        >
          Back
        </button>
      </div>
    );
  }
}
