import type { AuthContext } from '@twiggy/contracts';
import type { Container } from '../container';

/** Hono environment shared by every route module. */
export type AppEnv = {
  Variables: {
    /** Set by requireAuth; never read a user id from request input. */
    auth: AuthContext;
  };
};

/** Every route module exports a factory with this shape; app.ts mounts it. */
export type RouteFactory<T> = (container: Container) => T;
