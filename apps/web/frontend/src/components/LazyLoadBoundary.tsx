import {
  Component,
  createElement,
  lazy,
  Suspense,
  useMemo,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from 'react';

interface LazyLoadErrorBoundaryProps {
  children: ReactNode;
  onRetry: () => void;
  errorTestId?: string;
}

interface LazyLoadErrorBoundaryState {
  error: Error | null;
}

/** 懒加载区域的错误边界；动态 import 失败后由调用方刷新主文档。 */
export class LazyLoadErrorBoundary extends Component<
  LazyLoadErrorBoundaryProps,
  LazyLoadErrorBoundaryState
> {
  state: LazyLoadErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): LazyLoadErrorBoundaryState {
    return { error };
  }

  private retry = (): void => {
    // 动态 import 失败后，浏览器可能缓存同一个固定 URL 的失败记录；
    // 重新建 React.lazy 并不会改变这个事实。部署版本失配时刷新主文档，
    // 才能重新取得当前版本的 chunk。
    this.props.onRetry();
  };

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-border bg-card p-6 text-center"
          role="alert"
          data-testid={this.props.errorTestId ?? 'page-lazy-load-error'}
        >
          <p className="text-[13px] text-foreground">这部分内容加载失败</p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={this.retry}
              data-testid="page-lazy-load-retry-button"
              className="inline-flex h-8 items-center justify-center rounded-lg bg-primary px-3 text-[12.5px] font-medium text-primary-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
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
  errorTestId?: string;
  /** 测试替身；生产默认调用浏览器主文档刷新。 */
  reload?: () => void;
}

/**
 * Suspense + 错误边界的组合。
 *
 * 动态 import 失败后的恢复是刷新主文档：同一固定 URL 的失败记录可能由浏览器
 * 复用，单纯重建 React.lazy 实例并不能保证下一次 import 真正重新取 chunk。
 */
export function RetryableLazy<Props extends object>({
  load,
  props,
  fallback,
  errorTestId,
  reload: reloadPage = () => window.location.reload(),
}: RetryableLazyProps<Props>) {
  const LazyComponent = useMemo(
    () => lazy(load) as LazyExoticComponent<ComponentType<Props>>,
    [load],
  );
  return (
    <LazyLoadErrorBoundary
      errorTestId={errorTestId}
      onRetry={reloadPage}
    >
      <Suspense fallback={fallback}>
        {createElement(LazyComponent, props)}
      </Suspense>
    </LazyLoadErrorBoundary>
  );
}
