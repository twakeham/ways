/**
 * Safe expression language for rule-based decisions.
 *
 *   expr     := or
 *   or       := and ( '||' and )*
 *   and      := unary ( '&&' unary )*
 *   unary    := '!' unary | compare
 *   compare  := primary ( ( '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' ) primary )?
 *   primary  := number | string | true | false | null | identifier | '(' expr ')' | '[' (expr (',' expr)*)? ']'
 *
 * Identifiers may contain dots (e.g. `user.name`) and are resolved against a variables object.
 */

export const MAX_EXPRESSION_LENGTH = 1000;
const MAX_DEPTH = 50;

export class ExpressionError extends Error {
  constructor(
    message: string,
    public position: number,
  ) {
    super(message);
    this.name = 'ExpressionError';
  }
}

type Token =
  | { t: 'num'; v: number; p: number }
  | { t: 'str'; v: string; p: number }
  | { t: 'id'; v: string; p: number }
  | { t: 'op'; v: string; p: number }
  | { t: 'eof'; p: number };

export type Ast =
  | { k: 'lit'; v: unknown }
  | { k: 'var'; name: string }
  | { k: 'not'; e: Ast }
  | { k: 'bin'; op: string; l: Ast; r: Ast }
  | { k: 'arr'; items: Ast[] };

const OPS = ['==', '!=', '<=', '>=', '&&', '||', '<', '>', '!', '(', ')', '[', ']', ','];

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(src[i + 1] ?? '') && (out.length === 0 || out[out.length - 1].t === 'op' && !')]'.includes((out[out.length - 1] as any).v)))) {
      const m = /^-?\d+(\.\d+)?/.exec(src.slice(i))!;
      out.push({ t: 'num', v: Number(m[0]), p: i });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) {
          s += src[j + 1];
          j += 2;
        } else s += src[j++];
      }
      if (j >= src.length) throw new ExpressionError('Unterminated string', i);
      out.push({ t: 'str', v: s, p: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0], p: i });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) {
      out.push({ t: 'op', v: op, p: i });
      i += op.length;
      continue;
    }
    if (c === '=') throw new ExpressionError('Use "==" for comparison', i);
    throw new ExpressionError(`Unexpected character "${c}"`, i);
  }
  out.push({ t: 'eof', p: src.length });
  return out;
}

export function parseExpression(src: string): Ast {
  if (src.length > MAX_EXPRESSION_LENGTH) throw new ExpressionError('Expression is too long', 0);
  if (!src.trim()) throw new ExpressionError('Expression is empty', 0);
  const toks = tokenize(src);
  let pos = 0;
  let depth = 0;
  const peek = () => toks[pos];
  const isOp = (v: string) => peek().t === 'op' && (peek() as any).v === v;
  const isKw = (v: string) => peek().t === 'id' && (peek() as any).v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new ExpressionError(`Expected "${v}"`, peek().p);
    pos++;
  };
  const enter = () => {
    if (++depth > MAX_DEPTH) throw new ExpressionError('Expression is nested too deeply', peek().p);
  };

  function or(): Ast {
    let l = and();
    while (isOp('||') || isKw('or')) {
      pos++;
      l = { k: 'bin', op: '||', l, r: and() };
    }
    return l;
  }
  function and(): Ast {
    let l = unary();
    while (isOp('&&') || isKw('and')) {
      pos++;
      l = { k: 'bin', op: '&&', l, r: unary() };
    }
    return l;
  }
  function unary(): Ast {
    if (isOp('!') || isKw('not')) {
      pos++;
      enter();
      const e = unary();
      depth--;
      return { k: 'not', e };
    }
    return compare();
  }
  function compare(): Ast {
    const l = primary();
    const t = peek();
    if (t.t === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(t.v)) {
      pos++;
      return { k: 'bin', op: t.v, l, r: primary() };
    }
    if (isKw('in')) {
      pos++;
      return { k: 'bin', op: 'in', l, r: primary() };
    }
    return l;
  }
  function primary(): Ast {
    const t = peek();
    if (t.t === 'num' || t.t === 'str') {
      pos++;
      return { k: 'lit', v: t.v };
    }
    if (t.t === 'id') {
      pos++;
      if (t.v === 'true') return { k: 'lit', v: true };
      if (t.v === 'false') return { k: 'lit', v: false };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (['and', 'or', 'not', 'in'].includes(t.v)) throw new ExpressionError(`Unexpected "${t.v}"`, t.p);
      return { k: 'var', name: t.v };
    }
    if (isOp('(')) {
      pos++;
      enter();
      const e = or();
      depth--;
      expect(')');
      return e;
    }
    if (isOp('[')) {
      pos++;
      enter();
      const items: Ast[] = [];
      if (!isOp(']')) {
        items.push(or());
        while (isOp(',')) {
          pos++;
          items.push(or());
        }
      }
      depth--;
      expect(']');
      return { k: 'arr', items };
    }
    if (t.t === 'eof') throw new ExpressionError('Unexpected end of expression', t.p);
    throw new ExpressionError(`Unexpected "${(t as any).v}"`, t.p);
  }

  const ast = or();
  if (peek().t !== 'eof') throw new ExpressionError(`Unexpected "${(peek() as any).v}"`, peek().p);
  return ast;
}

export function lookupVariable(vars: Record<string, unknown>, name: string): unknown {
  if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
  let cur: any = vars;
  for (const part of name.split('.')) {
    if (cur == null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function isNumeric(v: unknown): boolean {
  return typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)));
}

function looseEquals(a: unknown, b: unknown): boolean {
  if ((typeof a === 'number' || typeof b === 'number') && isNumeric(a) && isNumeric(b)) return Number(a) === Number(b);
  if (a == null || b == null) return a == null && b == null;
  if (typeof a === 'string' && typeof b === 'string') return a === b;
  return a === b || String(a) === String(b);
}

export function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return !!v;
}

function evalAst(ast: Ast, vars: Record<string, unknown>): unknown {
  switch (ast.k) {
    case 'lit':
      return ast.v;
    case 'var':
      return lookupVariable(vars, ast.name);
    case 'arr':
      return ast.items.map((i) => evalAst(i, vars));
    case 'not':
      return !truthy(evalAst(ast.e, vars));
    case 'bin': {
      if (ast.op === '&&') return truthy(evalAst(ast.l, vars)) && truthy(evalAst(ast.r, vars));
      if (ast.op === '||') return truthy(evalAst(ast.l, vars)) || truthy(evalAst(ast.r, vars));
      const l = evalAst(ast.l, vars);
      const r = evalAst(ast.r, vars);
      switch (ast.op) {
        case '==':
          return looseEquals(l, r);
        case '!=':
          return !looseEquals(l, r);
        case 'in':
          if (Array.isArray(r)) return Array.isArray(l) ? l.every((x) => r.some((y) => looseEquals(x, y))) : r.some((y) => looseEquals(l, y));
          if (typeof r === 'string') return l != null && r.toLowerCase().includes(String(l).toLowerCase());
          return false;
        default: {
          if (l == null || r == null) return false;
          const bothNum = isNumeric(l) && isNumeric(r);
          const a: any = bothNum ? Number(l) : String(l);
          const b: any = bothNum ? Number(r) : String(r);
          if (ast.op === '<') return a < b;
          if (ast.op === '<=') return a <= b;
          if (ast.op === '>') return a > b;
          return a >= b;
        }
      }
    }
  }
}

export function evaluateExpression(src: string | Ast, vars: Record<string, unknown>): boolean {
  const ast = typeof src === 'string' ? parseExpression(src) : src;
  return truthy(evalAst(ast, vars));
}

export function referencedVariables(src: string | Ast): string[] {
  const ast = typeof src === 'string' ? parseExpression(src) : src;
  const out = new Set<string>();
  const walk = (a: Ast) => {
    if (a.k === 'var') out.add(a.name);
    else if (a.k === 'not') walk(a.e);
    else if (a.k === 'bin') {
      walk(a.l);
      walk(a.r);
    } else if (a.k === 'arr') a.items.forEach(walk);
  };
  walk(ast);
  return [...out];
}

/** Returns an error message, or null when the expression parses. */
export function checkExpression(src: string): string | null {
  try {
    parseExpression(src);
    return null;
  } catch (e) {
    return e instanceof ExpressionError ? `${e.message} (at ${e.position + 1})` : String(e);
  }
}
