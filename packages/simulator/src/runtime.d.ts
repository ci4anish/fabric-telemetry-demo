// The simulator core uses no DOM or Node APIs. These three exist in both browsers and Node 22 and
// are declared minimally here; every use is injectable, so tests replace them.
declare function setTimeout(callback: () => void, ms: number): unknown;
declare const crypto: { randomUUID(): string };
