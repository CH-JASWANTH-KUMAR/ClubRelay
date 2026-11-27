import React from 'react';
import { AlertTriangle, RotateCcw, Home } from 'lucide-react';
import { Button } from './Button';

function areResetKeysEqual(prevKeys = [], nextKeys = []) {
  if (prevKeys.length !== nextKeys.length) return false;
  return prevKeys.every((val, idx) => Object.is(val, nextKeys[idx]));
}

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
    };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage:
        error?.name && !error?.message
          ? 'An unexpected rendering issue occurred.'
          : 'An unexpected interface error occurred while loading this view.',
    };
  }

  componentDidCatch(error, errorInfo) {
    if (typeof this.props.onError === 'function') {
      this.props.onError(error, errorInfo);
    }
  }

  componentDidUpdate(prevProps) {
    if (
      this.state.hasError &&
      Array.isArray(this.props.resetKeys) &&
      !areResetKeysEqual(prevProps.resetKeys, this.props.resetKeys)
    ) {
      this.resetBoundary();
    }
  }

  resetBoundary = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (typeof this.props.onReset === 'function') {
      this.props.onReset();
    }
  };

  handleNavigateHome = () => {
    const homePath = this.props.homePath || '/';
    if (typeof this.props.onNavigateHome === 'function') {
      this.props.onNavigateHome(homePath);
      this.resetBoundary();
      return;
    }
    window.location.assign(homePath);
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const {
      title = 'Something went wrong in this view',
      description = 'Your data is safe. Try reloading this section or returning to your workspace home.',
      compact = false,
    } = this.props;

    return (
      <div
        role="alert"
        className={`w-full flex items-center justify-center ${
          compact ? 'py-8 px-4' : 'min-h-[60vh] p-6'
        }`}
      >
        <div className="max-w-md w-full rounded-xl border border-border bg-surface p-6 text-center shadow-subtle space-y-4">
          <div className="w-11 h-11 rounded-full bg-red-50 text-red-700 border border-red-200 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-5 h-5" />
          </div>

          <div className="space-y-1.5">
            <h2 className="font-heading text-base font-bold text-ink">{title}</h2>
            <p className="text-xs text-mutedSlate leading-relaxed">
              {description}
            </p>
            {this.state.errorMessage && (
              <p className="text-[11px] text-charcoal-500 pt-1">
                {this.state.errorMessage}
              </p>
            )}
          </div>

          <div className="flex items-center justify-center gap-2 pt-2">
            <Button type="button" size="sm" onClick={this.resetBoundary}>
              <RotateCcw className="w-3.5 h-3.5" />
              Try Again
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={this.handleNavigateHome}>
              <Home className="w-3.5 h-3.5" />
              Return Home
            </Button>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;

