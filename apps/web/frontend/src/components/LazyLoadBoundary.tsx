import {
  Component,
  createElement,
  lazy,
  Suspense,
  useState,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';

interface LazyLoadErrorBoundaryProps {
  children: ReactNode;
  onRetry: () => void;
}

interface LazyLoadErrorBoundaryState {
  error: Error | null;
}

/** 懒加载区域的可恢复错误边界；重试由父组件重新创建 lazy loader。 */
export class LazyLoadErrorBoundary extends Component<
  LazyLoadErrorBoundaryProps,
  LazyLoadErrorBoundaryState
> {
  state: LazyLoadErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): LazyLoadErrorBoundaryState {
    return { error };
  }

  private retry = (): void => {
    this.setState({ error: null });
    this.props.onRetry();
  };

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card p-6 text-center"
          role="alert"
          data-testid="page-lazy-load-error"
        >
          <p className="text-[13px] text-foreground">这部分内容加载失败</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={this.retry}
              data-testid="page-lazy-load-retry-button"
              className="inline-flex h-8 items-center justify-center rounded-lg bg-primary px-3 text-[12.5px] font-medium text-primary-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              重试
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              data-testid="page-lazy-load-refresh-button"
              className="inline-flex h-8 items-center justify-center rounded-lg border border-border bg-background px-3 text-[12.5px] text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              刷新页面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

interface RetryableLazyProps<Props extends object> {
  load: () => Promise<{ default: ComponentType<Props> }>;
  props: Props;
  fallback: ReactNode;
}

/**
 * Suspense + 错误边界的组合。每次重试都新建 lazy component，确保失败的动态
 * import 不会被 React.lazy 记住而永远无法恢复。
 */
export function RetryableLazy<Props extends object>({ load, props, fallback }: RetryableLazyProps<Props>) {
  const [attempt, setAttempt] = useState(0);
  const [LazyComponent, setLazyComponent] = useState<LazyExoticComponent<ComponentType<Props>>>(
    () => lazy(load) as LazyExoticComponent<ComponentType<Props>>,
  );
  const retry = (): void => {
    setLazyComponent(() => lazy(load) as LazyExoticComponent<ComponentType<Props>>);
    setAttempt((value) => value + 1);
  };
  return (
    <LazyLoadErrorBoundary key={attempt} onRetry={retry}>
      <Suspense fallback={fallback}>
        {createElement(LazyComponent, props)}
      </Suspense>
    </LazyLoadErrorBoundary>
  );
}
