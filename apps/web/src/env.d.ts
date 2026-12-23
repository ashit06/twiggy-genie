/// <reference types="vite/client" />

/** True only under `vite --mode mock` (dev and tests). Production builds compile the mock away. */
declare const __TWIGGY_MOCK__: boolean;
