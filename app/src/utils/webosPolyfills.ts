type ViewConstructor = new (
  buffer: ArrayBufferLike,
  byteOffset?: number,
  length?: number,
) => ArrayBufferView;

function cloneValue<T>(value: T, seen: WeakMap<object, unknown> = new WeakMap()): T {
  if (typeof value === 'symbol' || typeof value === 'function') {
    throw new TypeError('Value cannot be cloned');
  }
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value) as T;

  if (value instanceof Date) {
    const clone = new Date(value.getTime());
    seen.set(value, clone);
    return clone as T;
  }
  if (value instanceof RegExp) {
    const clone = new RegExp(value.source, value.flags);
    clone.lastIndex = value.lastIndex;
    seen.set(value, clone);
    return clone as T;
  }
  if (value instanceof ArrayBuffer) {
    const clone = value.slice(0);
    seen.set(value, clone);
    return clone as T;
  }
  if (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) {
    const clone = value.slice(0);
    seen.set(value, clone);
    return clone as T;
  }
  if (ArrayBuffer.isView(value)) {
    const buffer = cloneValue(value.buffer, seen);
    let clone: ArrayBufferView;
    if (value instanceof DataView) {
      clone = new DataView(buffer, value.byteOffset, value.byteLength);
    } else {
      const Constructor = Object.getPrototypeOf(value).constructor as ViewConstructor;
      const length = (value as unknown as { length: number }).length;
      clone = new Constructor(buffer, value.byteOffset, length);
    }
    seen.set(value, clone);
    return clone as T;
  }
  if (value instanceof Map) {
    const clone = new Map<unknown, unknown>();
    seen.set(value, clone);
    value.forEach((entryValue, key) => {
      clone.set(cloneValue(key, seen), cloneValue(entryValue, seen));
    });
    return clone as T;
  }
  if (value instanceof Set) {
    const clone = new Set<unknown>();
    seen.set(value, clone);
    value.forEach((entry) => clone.add(cloneValue(entry, seen)));
    return clone as T;
  }
  if (Array.isArray(value)) {
    const clone: unknown[] = new Array(value.length);
    seen.set(value, clone);
    Object.keys(value).forEach((key) => {
      Object.defineProperty(clone, key, {
        configurable: true,
        enumerable: true,
        value: cloneValue((value as unknown as Record<string, unknown>)[key], seen),
        writable: true,
      });
    });
    return clone as T;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError('Value cannot be cloned');
  }
  const clone = Object.create(prototype) as Record<string, unknown>;
  seen.set(value, clone);
  Object.keys(value).forEach((key) => {
    Object.defineProperty(clone, key, {
      configurable: true,
      enumerable: true,
      value: cloneValue((value as Record<string, unknown>)[key], seen),
      writable: true,
    });
  });
  return clone as T;
}

if (typeof globalThis.structuredClone !== 'function') {
  Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    value: function structuredCloneFallback<T>(value: T): T {
      return cloneValue(value);
    },
    writable: true,
  });
}

if (typeof Array.prototype.at !== 'function') {
  Object.defineProperty(Array.prototype, 'at', {
    configurable: true,
    value: function at<T>(this: T[], index: number): T | undefined {
      const integer = Math.trunc(Number(index));
      const normalized = (Number.isNaN(integer) ? 0 : integer) < 0 ? this.length + integer : integer;
      return normalized >= 0 && normalized < this.length ? this[normalized] : undefined;
    },
    writable: true,
  });
}

if (typeof Array.prototype.findLast !== 'function') {
  Object.defineProperty(Array.prototype, 'findLast', {
    configurable: true,
    value: function findLast<T>(
      this: T[],
      predicate: (value: T, index: number, array: T[]) => unknown,
      thisArg?: unknown,
    ): T | undefined {
      if (typeof predicate !== 'function') throw new TypeError('Predicate must be a function');
      for (let index = this.length - 1; index >= 0; index--) {
        const value = this[index]!;
        if (predicate.call(thisArg, value, index, this)) return value;
      }
      return undefined;
    },
    writable: true,
  });
}

if (typeof Array.prototype.findLastIndex !== 'function') {
  Object.defineProperty(Array.prototype, 'findLastIndex', {
    configurable: true,
    value: function findLastIndex<T>(
      this: T[],
      predicate: (value: T, index: number, array: T[]) => unknown,
      thisArg?: unknown,
    ): number {
      if (typeof predicate !== 'function') throw new TypeError('Predicate must be a function');
      for (let index = this.length - 1; index >= 0; index--) {
        if (predicate.call(thisArg, this[index]!, index, this)) return index;
      }
      return -1;
    },
    writable: true,
  });
}

if (typeof String.prototype.at !== 'function') {
  Object.defineProperty(String.prototype, 'at', {
    configurable: true,
    value: function at(this: string, index: number): string | undefined {
      const value = String(this);
      const integer = Math.trunc(Number(index));
      const normalized = (Number.isNaN(integer) ? 0 : integer) < 0 ? value.length + integer : integer;
      return normalized >= 0 && normalized < value.length ? value[normalized] : undefined;
    },
    writable: true,
  });
}

if (typeof Object.hasOwn !== 'function') {
  Object.defineProperty(Object, 'hasOwn', {
    configurable: true,
    value: (object: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(object, key),
    writable: true,
  });
}

if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout !== 'function') {
  Object.defineProperty(AbortSignal, 'timeout', {
    configurable: true,
    writable: true,
    value: (ms: number) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ms);
      controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
      return controller.signal;
    },
  });
}

if (globalThis.crypto && typeof globalThis.crypto.randomUUID !== 'function') {
  const cryptoApi = globalThis.crypto;
  Object.defineProperty(cryptoApi, 'randomUUID', {
    configurable: true,
    value: () => {
      const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
      return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`;
    },
    writable: true,
  });
}
