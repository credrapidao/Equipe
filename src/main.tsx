import {Component, ErrorInfo, ReactNode, StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorDetail: string;
}

class AppErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  declare props: ErrorBoundaryProps;
  declare setState: (state: Partial<ErrorBoundaryState>) => void;
  state: ErrorBoundaryState = { hasError: false, errorDetail: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    if (error?.name === 'NotFoundError') {
      return { hasError: false, errorDetail: '' };
    }
    return {
      hasError: true,
      errorDetail: error?.message ? `${error.name || 'Error'}: ${error.message}` : 'Erro desconhecido',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Erro inesperado na interface:', error, info);
    if (error?.name === 'NotFoundError') {
      this.setState({ hasError: false, errorDetail: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-zinc-50 p-6 font-sans">
          <div className="max-w-md w-full bg-white rounded-3xl border border-zinc-200 p-8 shadow-lg text-center space-y-4">
            <h2 className="text-xl font-extrabold text-zinc-900">Ops! Algo saiu do esperado</h2>
            <p className="text-sm text-zinc-600">
              Ocorreu uma falha temporária ao exibir a tela. Sua sessão foi mantida.
            </p>
            {this.state.errorDetail && (
              <p className="text-[11px] text-zinc-400 break-words bg-zinc-50 rounded-xl px-3 py-2 border border-zinc-100">
                {this.state.errorDetail}
              </p>
            )}
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, errorDetail: '' })}
              className="w-full min-h-[44px] rounded-xl bg-zinc-900 text-white font-bold text-sm hover:bg-zinc-800 transition-colors"
            >
              Tentar novamente
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
