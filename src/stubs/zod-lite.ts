/**
 * Lightweight drop-in runtime subset of Zod v4 covering only the schema primitives
 * used by this plugin, eliminating ~75 KB of unused Zod internals from the bundle.
 */

const INVALID = Symbol('INVALID');
type InvalidToken = typeof INVALID;

export interface ZodIssue {
  code: string;
  path: (string | number)[];
  message: string;
  [key: string]: unknown;
}

export class ZodError extends Error {
  readonly issues: ZodIssue[];

  constructor(issues: ZodIssue[]) {
    super(JSON.stringify(issues, null, 2));
    this.name = 'ZodError';
    this.issues = issues;
  }

  get errors(): ZodIssue[] {
    return this.issues;
  }
}

export type SafeParseReturnType<T> =
  { success: true; data: T } | { success: false; error: ZodError };

export interface RefinementCtx {
  addIssue: (issue: {
    code?: string;
    message?: string;
    path?: (string | number)[];
    [key: string]: unknown;
  }) => void;
}

type CheckFn<T> = (val: T, path: (string | number)[], issues: ZodIssue[]) => boolean;

function cloneDefault<T>(val: T): T {
  if (typeof val === 'function') {
    return (val as () => T)();
  }
  if (Array.isArray(val)) {
    return (val as unknown[]).map(item => cloneDefault(item)) as unknown as T;
  }
  if (val !== null && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = cloneDefault(v);
    }
    return out as T;
  }
  return val;
}

const refinementsMap = new WeakMap<object, ((val: unknown, ctx: RefinementCtx) => void)[]>();

export abstract class ZodType<T = unknown> {
  readonly _output!: T;

  abstract _parseValue(
    val: unknown,
    path: (string | number)[],
    issues: ZodIssue[]
  ): T | InvalidToken;

  _parse(val: unknown, path: (string | number)[], issues: ZodIssue[]): T | InvalidToken {
    const res = this._parseValue(val, path, issues);
    if (res === INVALID) return INVALID;
    const refinements = refinementsMap.get(this);
    if (refinements && refinements.length > 0) {
      let failed = false;
      const ctx: RefinementCtx = {
        addIssue: issue => {
          failed = true;
          issues.push({
            code: issue.code ?? 'custom',
            message: issue.message ?? 'Invalid input',
            ...issue,
            path: issue.path ? [...path, ...issue.path] : [...path]
          });
        }
      };
      for (let i = 0; i < refinements.length; i++) {
        refinements[i](res, ctx);
      }
      if (failed) return INVALID;
    }
    return res;
  }

  parse(val: unknown): T {
    const issues: ZodIssue[] = [];
    const res = this._parse(val, [], issues);
    if (res === INVALID || issues.length > 0) {
      throw new ZodError(issues);
    }
    return res;
  }

  safeParse(val: unknown): SafeParseReturnType<T> {
    const issues: ZodIssue[] = [];
    const res = this._parse(val, [], issues);
    if (res === INVALID || issues.length > 0) {
      return { success: false, error: new ZodError(issues) };
    }
    return { success: true, data: res };
  }

  optional(): ZodOptional<this> {
    return new ZodOptional(this);
  }

  nullable(): ZodNullable<this> {
    return new ZodNullable(this);
  }

  default(defaultValue: T | (() => T)): ZodDefault<this> {
    return new ZodDefault(this, defaultValue);
  }

  or<U extends ZodType<unknown>>(other: U): ZodUnion<readonly [this, U]> {
    return new ZodUnion([this, other] as const);
  }

  superRefine(fn: (val: T, ctx: RefinementCtx) => void): this {
    const clone = Object.create(Object.getPrototypeOf(this) as object | null) as this;
    Object.assign(clone, this);
    const prev = refinementsMap.get(this) ?? [];
    refinementsMap.set(clone, [...prev, fn as (val: unknown, ctx: RefinementCtx) => void]);
    return clone;
  }
}

export class ZodString extends ZodType<string> {
  private readonly checks: CheckFn<string>[];

  constructor(checks: CheckFn<string>[] = []) {
    super();
    this.checks = checks;
  }

  private withCheck(fn: CheckFn<string>): ZodString {
    return new ZodString([...this.checks, fn]);
  }

  min(length: number, message?: string): ZodString {
    return this.withCheck((val, path, issues) => {
      if (val.length < length) {
        issues.push({
          code: 'too_small',
          minimum: length,
          origin: 'string',
          path: [...path],
          message: message ?? `Too small: expected string to have >=${length} characters`
        });
        return false;
      }
      return true;
    });
  }

  max(length: number, message?: string): ZodString {
    return this.withCheck((val, path, issues) => {
      if (val.length > length) {
        issues.push({
          code: 'too_big',
          maximum: length,
          origin: 'string',
          path: [...path],
          message: message ?? `Too big: expected string to have <=${length} characters`
        });
        return false;
      }
      return true;
    });
  }

  regex(pattern: RegExp, message?: string): ZodString {
    return this.withCheck((val, path, issues) => {
      const re =
        pattern.global || pattern.sticky
          ? new RegExp(pattern.source, pattern.flags.replace(/g/g, ''))
          : pattern;
      if (!re.test(val)) {
        issues.push({
          code: 'invalid_format',
          format: 'regex',
          path: [...path],
          message: message ?? 'Invalid string'
        });
        return false;
      }
      return true;
    });
  }

  url(message?: string): ZodString {
    return this.withCheck((val, path, issues) => {
      try {
        const parsed = new URL(val);
        if (!parsed.protocol || parsed.protocol === ':') {
          throw new Error('Invalid URL');
        }
        return true;
      } catch {
        issues.push({
          code: 'invalid_format',
          format: 'url',
          path: [...path],
          message: message ?? 'Invalid URL'
        });
        return false;
      }
    });
  }

  _parseValue(val: unknown, path: (string | number)[], issues: ZodIssue[]): string | InvalidToken {
    if (typeof val !== 'string') {
      issues.push({
        code: 'invalid_type',
        expected: 'string',
        path: [...path],
        message: `Invalid input: expected string, received ${typeof val}`
      });
      return INVALID;
    }
    let ok = true;
    for (let i = 0; i < this.checks.length; i++) {
      if (!this.checks[i](val, path, issues)) ok = false;
    }
    return ok ? val : INVALID;
  }
}

export class ZodNumber extends ZodType<number> {
  private readonly checks: CheckFn<number>[];

  constructor(checks: CheckFn<number>[] = []) {
    super();
    this.checks = checks;
  }

  private withCheck(fn: CheckFn<number>): ZodNumber {
    return new ZodNumber([...this.checks, fn]);
  }

  int(message?: string): ZodNumber {
    return this.withCheck((val, path, issues) => {
      if (!Number.isSafeInteger(val)) {
        issues.push({
          code: 'invalid_type',
          expected: 'int',
          path: [...path],
          message: message ?? 'Invalid input: expected int, received number'
        });
        return false;
      }
      return true;
    });
  }

  min(minimum: number, message?: string): ZodNumber {
    return this.withCheck((val, path, issues) => {
      if (val < minimum) {
        issues.push({
          code: 'too_small',
          minimum,
          origin: 'number',
          path: [...path],
          message: message ?? `Too small: expected number to be >=${minimum}`
        });
        return false;
      }
      return true;
    });
  }

  max(maximum: number, message?: string): ZodNumber {
    return this.withCheck((val, path, issues) => {
      if (val > maximum) {
        issues.push({
          code: 'too_big',
          maximum,
          origin: 'number',
          path: [...path],
          message: message ?? `Too big: expected number to be <=${maximum}`
        });
        return false;
      }
      return true;
    });
  }

  _parseValue(val: unknown, path: (string | number)[], issues: ZodIssue[]): number | InvalidToken {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      issues.push({
        code: 'invalid_type',
        expected: 'number',
        path: [...path],
        message: `Invalid input: expected number, received ${typeof val}`
      });
      return INVALID;
    }
    let ok = true;
    for (let i = 0; i < this.checks.length; i++) {
      if (!this.checks[i](val, path, issues)) ok = false;
    }
    return ok ? val : INVALID;
  }
}

export class ZodBoolean extends ZodType<boolean> {
  _parseValue(val: unknown, path: (string | number)[], issues: ZodIssue[]): boolean | InvalidToken {
    if (typeof val !== 'boolean') {
      issues.push({
        code: 'invalid_type',
        expected: 'boolean',
        path: [...path],
        message: `Invalid input: expected boolean, received ${typeof val}`
      });
      return INVALID;
    }
    return val;
  }
}

export class ZodLiteral<T extends string | number | boolean | null | undefined> extends ZodType<T> {
  readonly value: T;

  constructor(value: T) {
    super();
    this.value = value;
  }

  _parseValue(val: unknown, path: (string | number)[], issues: ZodIssue[]): T | InvalidToken {
    if (val !== this.value) {
      issues.push({
        code: 'invalid_value',
        values: [this.value],
        path: [...path],
        message: `Invalid input: expected ${JSON.stringify(this.value)}`
      });
      return INVALID;
    }
    return val as T;
  }
}

export class ZodEnum<T extends readonly string[]> extends ZodType<T[number]> {
  readonly options: T;
  private readonly valueSet: Set<string>;

  constructor(values: T) {
    super();
    this.options = values;
    this.valueSet = new Set(values);
  }

  _parseValue(
    val: unknown,
    path: (string | number)[],
    issues: ZodIssue[]
  ): T[number] | InvalidToken {
    if (typeof val !== 'string' || !this.valueSet.has(val)) {
      issues.push({
        code: 'invalid_value',
        values: [...this.options],
        path: [...path],
        message: `Invalid option: expected one of ${this.options.join('|')}`
      });
      return INVALID;
    }
    return val;
  }
}

export class ZodArray<T extends ZodType<unknown>> extends ZodType<T['_output'][]> {
  readonly element: T;

  constructor(element: T) {
    super();
    this.element = element;
  }

  _parseValue(
    val: unknown,
    path: (string | number)[],
    issues: ZodIssue[]
  ): T['_output'][] | InvalidToken {
    if (!Array.isArray(val)) {
      issues.push({
        code: 'invalid_type',
        expected: 'array',
        path: [...path],
        message: `Invalid input: expected array, received ${typeof val}`
      });
      return INVALID;
    }
    const out = new Array<T['_output']>(val.length);
    let ok = true;
    for (let i = 0; i < val.length; i++) {
      const item = this.element._parse(val[i], [...path, i], issues);
      if (item === INVALID) {
        ok = false;
      } else {
        out[i] = item;
      }
    }
    return ok ? out : INVALID;
  }
}

export type ZodRawShape = Record<string, ZodType<unknown>>;

type OptionalKeys<S extends ZodRawShape> = {
  [K in keyof S]: undefined extends S[K]['_output'] ? K : never;
}[keyof S];

type RequiredKeys<S extends ZodRawShape> = Exclude<keyof S, OptionalKeys<S>>;

type Flatten<T> = { [K in keyof T]: T[K] };

type InferObjectShape<S extends ZodRawShape> = Flatten<
  {
    [K in RequiredKeys<S>]: S[K]['_output'];
  } & {
    [K in OptionalKeys<S>]?: S[K]['_output'];
  }
>;

export class ZodObject<S extends ZodRawShape> extends ZodType<InferObjectShape<S>> {
  readonly shape: S;
  private readonly keys: string[];

  constructor(shape: S) {
    super();
    this.shape = shape;
    this.keys = Object.keys(shape);
  }

  _parseValue(
    val: unknown,
    path: (string | number)[],
    issues: ZodIssue[]
  ): InferObjectShape<S> | InvalidToken {
    if (typeof val !== 'object' || val === null || Array.isArray(val)) {
      issues.push({
        code: 'invalid_type',
        expected: 'object',
        path: [...path],
        message: `Invalid input: expected object, received ${val === null ? 'null' : Array.isArray(val) ? 'array' : typeof val}`
      });
      return INVALID;
    }
    const record = val as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    let ok = true;
    for (let i = 0; i < this.keys.length; i++) {
      const key = this.keys[i];
      const fieldSchema = this.shape[key];
      const parsed = fieldSchema._parse(record[key], [...path, key], issues);
      if (parsed === INVALID) {
        ok = false;
      } else if (parsed !== undefined || Object.prototype.hasOwnProperty.call(record, key)) {
        out[key] = parsed;
      }
    }
    return ok ? (out as InferObjectShape<S>) : INVALID;
  }
}

export class ZodOptional<T extends ZodType<unknown>> extends ZodType<T['_output'] | undefined> {
  readonly innerType: T;

  constructor(innerType: T) {
    super();
    this.innerType = innerType;
  }

  _parseValue(
    val: unknown,
    path: (string | number)[],
    issues: ZodIssue[]
  ): T['_output'] | undefined | InvalidToken {
    if (val === undefined) {
      if (this.innerType instanceof ZodDefault) {
        return this.innerType._parse(val, path, issues);
      }
      return undefined;
    }
    return this.innerType._parse(val, path, issues);
  }
}

export class ZodNullable<T extends ZodType<unknown>> extends ZodType<T['_output'] | null> {
  readonly innerType: T;

  constructor(innerType: T) {
    super();
    this.innerType = innerType;
  }

  _parseValue(
    val: unknown,
    path: (string | number)[],
    issues: ZodIssue[]
  ): T['_output'] | null | InvalidToken {
    if (val === null) return null;
    return this.innerType._parse(val, path, issues);
  }
}

export class ZodDefault<T extends ZodType<unknown>> extends ZodType<
  Exclude<T['_output'], undefined>
> {
  readonly innerType: T;
  private readonly defaultValue: T['_output'] | (() => T['_output']);

  constructor(innerType: T, defaultValue: T['_output'] | (() => T['_output'])) {
    super();
    this.innerType = innerType;
    this.defaultValue = defaultValue;
  }

  _parseValue(
    val: unknown,
    path: (string | number)[],
    issues: ZodIssue[]
  ): Exclude<T['_output'], undefined> | InvalidToken {
    if (val === undefined) {
      return cloneDefault(this.defaultValue) as Exclude<T['_output'], undefined>;
    }
    return this.innerType._parse(val, path, issues) as
      Exclude<T['_output'], undefined> | InvalidToken;
  }
}

export class ZodUnion<T extends readonly [ZodType<unknown>, ...ZodType<unknown>[]]> extends ZodType<
  T[number]['_output']
> {
  readonly options: T;

  constructor(options: T) {
    super();
    this.options = options;
  }

  _parseValue(
    val: unknown,
    path: (string | number)[],
    issues: ZodIssue[]
  ): T[number]['_output'] | InvalidToken {
    for (let i = 0; i < this.options.length; i++) {
      const subIssues: ZodIssue[] = [];
      const res = this.options[i]._parse(val, path, subIssues);
      if (res !== INVALID && subIssues.length === 0) {
        return res;
      }
    }
    issues.push({
      code: 'invalid_union',
      path: [...path],
      message: 'Invalid input'
    });
    return INVALID;
  }
}

export class ZodDiscriminatedUnion<
  D extends string,
  T extends readonly ZodObject<ZodRawShape>[]
> extends ZodType<T[number]['_output']> {
  readonly discriminator: D;
  readonly options: T;
  private readonly optionMap: Map<unknown, ZodObject<ZodRawShape>>;

  constructor(discriminator: D, options: T) {
    super();
    this.discriminator = discriminator;
    this.options = options;
    this.optionMap = new Map();
    for (let i = 0; i < options.length; i++) {
      const field = options[i].shape[discriminator];
      if (field instanceof ZodLiteral) {
        this.optionMap.set(field.value, options[i]);
      } else if (field instanceof ZodEnum) {
        const opts = field.options as readonly string[];
        for (let j = 0; j < opts.length; j++) {
          this.optionMap.set(opts[j], options[i]);
        }
      }
    }
  }

  _parseValue(
    val: unknown,
    path: (string | number)[],
    issues: ZodIssue[]
  ): T[number]['_output'] | InvalidToken {
    if (typeof val !== 'object' || val === null || Array.isArray(val)) {
      issues.push({
        code: 'invalid_type',
        expected: 'object',
        path: [...path],
        message: 'Invalid input: expected object'
      });
      return INVALID;
    }
    const key = (val as Record<string, unknown>)[this.discriminator];
    const matched = this.optionMap.get(key);
    if (!matched) {
      issues.push({
        code: 'invalid_union',
        path: [...path, this.discriminator],
        message: `Invalid discriminator value for "${this.discriminator}"`
      });
      return INVALID;
    }
    return matched._parse(val, path, issues);
  }
}

export const NEVER = undefined as never;

export const ZodIssueCode = {
  custom: 'custom',
  invalid_type: 'invalid_type',
  invalid_value: 'invalid_value',
  invalid_format: 'invalid_format',
  invalid_union: 'invalid_union',
  too_small: 'too_small',
  too_big: 'too_big'
} as const;

export const string = () => new ZodString();
export const url = (message?: string) => new ZodString().url(message);
export const number = () => new ZodNumber();
export const boolean = () => new ZodBoolean();
export const literal = <T extends string | number | boolean | null | undefined>(value: T) =>
  new ZodLiteral(value);
const _enum = <const T extends readonly string[]>(values: T) => new ZodEnum(values);
export { _enum as enum };
export const array = <T extends ZodType<unknown>>(schema: T) => new ZodArray(schema);
export const object = <S extends ZodRawShape>(shape: S) => new ZodObject(shape);
export const discriminatedUnion = <
  D extends string,
  const T extends readonly ZodObject<ZodRawShape>[]
>(
  discriminator: D,
  options: T
) => new ZodDiscriminatedUnion(discriminator, options);

export const z = {
  ZodError,
  ZodType,
  ZodIssueCode,
  NEVER,
  string,
  url,
  number,
  boolean,
  literal,
  enum: _enum,
  array,
  object,
  discriminatedUnion
};

export type infer<T extends ZodType<unknown>> = T['_output'];

// eslint-disable-next-line @typescript-eslint/no-namespace -- Expose z.infer<T> namespace type helper matching zod@4
export namespace z {
  export type infer<T extends ZodType<unknown>> = T['_output'];
}

export default z;
