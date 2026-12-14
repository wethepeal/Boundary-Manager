import type { IncomingHttpHeaders } from 'node:http';
import { DaemonError } from './errors.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RouteRequest {
  readonly method: HttpMethod;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly headers: IncomingHttpHeaders;
  readonly body: unknown;
}

export interface RouteResponse {
  readonly status?: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export type RouteHandler = (req: RouteRequest) => RouteResponse | Promise<RouteResponse>;

export interface RouteDefinition {
  readonly method: HttpMethod;
  readonly path: string;
  readonly handler: RouteHandler;
  /** 默认 true：所有路由必须携带 runtime.json 中的 Bearer 令牌。 */
  readonly auth?: boolean;
}

export interface RouteMatch {
  readonly route: RouteDefinition;
  readonly params: Readonly<Record<string, string>>;
}

const METHODS: readonly HttpMethod[] = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

function splitPath(path: string): string[] {
  const trimmed = path.split('?')[0] ?? path;
  const withoutTrailing =
    trimmed.length > 1 && trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
  return withoutTrailing.split('/').filter((segment) => segment.length > 0);
}

function decodeSegment(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/**
 * 极简路由表：支持静态段与 `:param` 动态段，默认所有路由需鉴权。
 * 不提供任何删除/修改审计事件的隐式路由；方法不匹配返回 405。
 */
export class Router {
  private readonly routes: RouteDefinition[] = [];

  add(route: RouteDefinition): void {
    if (!METHODS.includes(route.method)) {
      throw new DaemonError('BM_ROUTE_INVALID', `不支持的 HTTP 方法：${String(route.method)}`);
    }
    if (typeof route.path !== 'string' || !route.path.startsWith('/')) {
      throw new DaemonError('BM_ROUTE_INVALID', `路由路径必须以 / 开头：${String(route.path)}`);
    }
    const duplicate = this.routes.some(
      (existing) => existing.method === route.method && existing.path === route.path,
    );
    if (duplicate) {
      throw new DaemonError('BM_ROUTE_CONFLICT', `路由重复：${route.method} ${route.path}`);
    }
    this.routes.push(route);
  }

  list(): readonly RouteDefinition[] {
    return [...this.routes];
  }

  match(method: string, path: string): RouteMatch | undefined {
    const requestSegments = splitPath(path);
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const routeSegments = splitPath(route.path);
      if (routeSegments.length !== requestSegments.length) continue;
      const params: Record<string, string> = {};
      let matched = true;
      for (let index = 0; index < routeSegments.length; index += 1) {
        const routeSegment = routeSegments[index] ?? '';
        const requestSegment = requestSegments[index] ?? '';
        if (routeSegment.startsWith(':')) {
          const decoded = decodeSegment(requestSegment);
          if (decoded === undefined || decoded === '') {
            matched = false;
            break;
          }
          params[routeSegment.slice(1)] = decoded;
        } else if (routeSegment !== requestSegment) {
          matched = false;
          break;
        }
      }
      if (matched) return { route, params };
    }
    return undefined;
  }

  allowedMethods(path: string): HttpMethod[] {
    const allowed: HttpMethod[] = [];
    for (const route of this.routes) {
      if (this.match(route.method, path) !== undefined && !allowed.includes(route.method)) {
        allowed.push(route.method);
      }
    }
    return allowed;
  }
}
