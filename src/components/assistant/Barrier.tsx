import { Component, type ReactNode } from "react";

/** Une panne de l'assistant (ou son fichier qui ne se charge pas) n'emporte jamais l'écran : la caisse continue. */
export class Barrier extends Component<{ children: ReactNode; onError?: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown) {
    console.error("assistant", e);
    this.props.onError?.();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
