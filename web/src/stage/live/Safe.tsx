import { Component, type ReactNode } from 'react';

interface SafeProps {
  name: string;
  children: ReactNode;
  onError?: (component: string, error: string) => void;
}

/**
 * 画面自愈：某个区域渲染出错时先隐藏它，上报服务端（服务端会重发快照），2 秒后自动重新挂载。
 * 一个面板坏了不会拖垮整个直播画面。
 */
export class Safe extends Component<SafeProps, { failed: boolean; key: number }> {
  override state = { failed: false, key: 0 };
  private timer: number | undefined;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error) {
    this.props.onError?.(this.props.name, `${error.name}: ${error.message}`.slice(0, 180));
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.setState((s) => ({ failed: false, key: s.key + 1 })), 2_000);
  }

  override componentWillUnmount() {
    window.clearTimeout(this.timer);
  }

  override render() {
    if (this.state.failed) return null;
    return <SafeInner key={this.state.key}>{this.props.children}</SafeInner>;
  }
}

function SafeInner({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
