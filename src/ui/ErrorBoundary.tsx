import { Component, ErrorInfo, ReactNode } from 'react';

interface State {
  failed: boolean;
}

export default class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Wallet UI failed', error, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return <main className="wallet-shell"><p className="form-error" role="alert">Не удалось отобразить интерфейс кошелька. Заблокируйте и снова откройте кошелёк, затем повторите попытку.</p></main>;
    }
    return this.props.children;
  }
}
