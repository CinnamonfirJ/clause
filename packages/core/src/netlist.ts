/**
 * Gate-level NAND netlists for rule Templates E and B, and a simulator that runs them.
 *
 * Purpose (PRD §6 "Local netlist sim", TAPE-X-INTEGRATION §3.3):
 *   - the gateway and rule tester evaluate verdicts through real gates (`netlistEngine`), not only
 *     through the behavioural reference model;
 *   - TapeOut gets a REFERENCE netlist (JSON + structural Verilog, `npm run netlists`) that is proven
 *     equal to the reference model on all 10,008 vectors. It is not the taped-out circuit: the partner's
 *     own netlist and the processor that evaluates it remain authoritative on-chain.
 *
 * Wire numbering:
 *   0 … 327   input bits. Wire i = byte ⌊i / 8⌋ of the 41-byte input, bit (7 − i mod 8): byte 0 first,
 *             most-significant bit first (the same order as the bytes on the wire).
 *   328, 329  constant 0 and constant 1 (tie cells).
 *   330 + g   output of gate g = NAND(gates[g][0], gates[g][1]). Gates are in topological order.
 *
 * Construction notes: the builder folds constants, hashes structurally (identical NANDs are shared),
 * removes double inversions and finally sweeps away every gate the output does not depend on.
 */
import { INPUT_LENGTH } from './input.js';
import type { RuleEngine, TemplateId, Verdict } from './rules.js';
import { TEMPLATES } from './rules.js';

export const INPUT_BITS = INPUT_LENGTH * 8;
export const CONST0 = INPUT_BITS;
export const CONST1 = INPUT_BITS + 1;
export const FIRST_GATE = INPUT_BITS + 2;
export const NETLIST_FORMAT = 'clause-nand-netlist/1';

export interface Netlist {
  format: typeof NETLIST_FORMAT;
  template: TemplateId;
  rule: string;
  inputBits: number;
  bitOrder: string;
  constants: { zero: number; one: number };
  /** gates[g] = [a, b]; wire FIRST_GATE + g = NAND(a, b). */
  gates: [number, number][];
  output: number;
  stats: { nand: number; depth: number };
}

type Wire = number;

class Builder {
  gates: [Wire, Wire][] = [];
  private memo = new Map<string, Wire>();
  /** For gates of the form NAND(x, x): wire → x, so NOT(NOT x) folds to x. */
  private inverts = new Map<Wire, Wire>();

  nand(a: Wire, b: Wire): Wire {
    if (a === CONST0 || b === CONST0) return CONST1;
    if (a === CONST1 && b === CONST1) return CONST0;
    if (a === CONST1) return this.not(b);
    if (b === CONST1) return this.not(a);
    if (a === b) return this.not(a);
    return this.raw(a, b);
  }

  not(a: Wire): Wire {
    if (a === CONST0) return CONST1;
    if (a === CONST1) return CONST0;
    const inner = this.inverts.get(a);
    if (inner !== undefined) return inner;
    const w = this.raw(a, a);
    this.inverts.set(w, a);
    return w;
  }

  private raw(a: Wire, b: Wire): Wire {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;
    const w = FIRST_GATE + this.gates.length;
    this.gates.push(a < b ? [a, b] : [b, a]);
    this.memo.set(key, w);
    return w;
  }

  and(a: Wire, b: Wire): Wire {
    return this.not(this.nand(a, b));
  }

  /** 4-NAND XOR. */
  xor(a: Wire, b: Wire): Wire {
    const t = this.nand(a, b);
    return this.nand(this.nand(a, t), this.nand(b, t));
  }

  xnor(a: Wire, b: Wire): Wire {
    return this.not(this.xor(a, b));
  }

  andAll(ws: Wire[]): Wire {
    if (ws.length === 0) return CONST1;
    let layer = ws;
    while (layer.length > 1) {
      const next: Wire[] = [];
      for (let i = 0; i < layer.length; i += 2) next.push(i + 1 < layer.length ? this.and(layer[i], layer[i + 1]) : layer[i]);
      layer = next;
    }
    return layer[0];
  }

  /** Classic 9-NAND full adder. Returns [sum, carry]. */
  fullAdd(a: Wire, b: Wire, c: Wire): [Wire, Wire] {
    const t1 = this.nand(a, b);
    const x = this.nand(this.nand(a, t1), this.nand(b, t1)); // a ⊕ b
    const t4 = this.nand(x, c);
    const sum = this.nand(this.nand(x, t4), this.nand(c, t4));
    const carry = this.nand(t4, t1);
    return [sum, carry];
  }

  /** Ripple-carry a + b (LSB-first, equal widths). Returns width + 1 bits. */
  add(a: Wire[], b: Wire[]): Wire[] {
    const out: Wire[] = [];
    let c: Wire = CONST0;
    for (let i = 0; i < a.length; i++) {
      const [s, co] = this.fullAdd(a[i], b[i], c);
      out.push(s);
      c = co;
    }
    out.push(c);
    return out;
  }

  /** a ≤ s (LSB-first; a is zero-extended to s's width). Carry-out of s + ~a + 1 is 1 iff s ≥ a. */
  lessOrEqual(a: Wire[], s: Wire[]): Wire {
    let c: Wire = CONST1;
    for (let i = 0; i < s.length; i++) {
      const na = this.not(i < a.length ? a[i] : CONST0);
      c = this.fullAdd(s[i], na, c)[1];
    }
    return c;
  }
}

/** LSB-first wires of a big-endian field at `offset` spanning `size` bytes. */
function field(offset: number, size: number): Wire[] {
  const ws: Wire[] = [];
  for (let k = 0; k < size * 8; k++) {
    const byte = offset + size - 1 - (k >> 3);
    ws.push(byte * 8 + (7 - (k & 7)));
  }
  return ws;
}

/** Keep only gates the output depends on; renumber densely. */
function sweep(gates: [Wire, Wire][], output: Wire): { gates: [Wire, Wire][]; output: Wire } {
  const live = new Uint8Array(gates.length);
  const stack = [output];
  while (stack.length) {
    const w = stack.pop()!;
    if (w < FIRST_GATE) continue;
    const g = w - FIRST_GATE;
    if (live[g]) continue;
    live[g] = 1;
    stack.push(gates[g][0], gates[g][1]);
  }
  const remap = new Map<Wire, Wire>();
  const kept: [Wire, Wire][] = [];
  const map = (w: Wire) => (w < FIRST_GATE ? w : remap.get(w)!);
  gates.forEach(([a, b], g) => {
    if (!live[g]) return;
    remap.set(FIRST_GATE + g, FIRST_GATE + kept.length);
    kept.push([map(a), map(b)]);
  });
  return { gates: kept, output: map(output) };
}

function depthOf(gates: [Wire, Wire][], output: Wire): number {
  const d = new Uint32Array(FIRST_GATE + gates.length);
  gates.forEach(([a, b], g) => {
    d[FIRST_GATE + g] = 1 + Math.max(d[a], d[b]);
  });
  return d[output];
}

export function buildNetlist(template: TemplateId): Netlist {
  const b = new Builder();
  const status = field(28, 1); // LSB-first
  // statusOK: the byte is exactly 0x01 (reference model, statusOkFromByte).
  const statusOK = b.andAll([status[0], ...status.slice(1).map((w) => b.not(w))]);
  // arrival ≤ deadline + grace, 33-bit sum (no uint32 overflow).
  const onTime = b.lessOrEqual(field(16, 4), b.add(field(20, 4), field(24, 4)));

  let middle: Wire;
  if (template === 'E') {
    const resp = field(0, 8);
    const sealed = field(8, 8);
    middle = b.andAll(resp.map((w, i) => b.xnor(w, sealed[i])));
  } else {
    // |d − q| ≤ t  ⇔  d ≤ q + t  AND  q ≤ d + t   (33-bit sums, exact over all uint32 values)
    const d = field(29, 4);
    const q = field(33, 4);
    const t = field(37, 4);
    middle = b.and(b.lessOrEqual(d, b.add(q, t)), b.lessOrEqual(q, b.add(d, t)));
  }
  const verdict = b.andAll([statusOK, middle, onTime]);
  const { gates, output } = sweep(b.gates, verdict);
  return {
    format: NETLIST_FORMAT,
    template,
    rule: TEMPLATES[template].rule,
    inputBits: INPUT_BITS,
    bitOrder: 'wire i = input byte floor(i/8), bit (7 - i mod 8): byte 0 first, MSB first',
    constants: { zero: CONST0, one: CONST1 },
    gates,
    output,
    stats: { nand: gates.length, depth: depthOf(gates, output) },
  };
}

const cache = new Map<TemplateId, Netlist>();
export function netlistFor(template: TemplateId): Netlist {
  let n = cache.get(template);
  if (!n) cache.set(template, (n = buildNetlist(template)));
  return n;
}

/** Evaluate a netlist on a 41-byte input. */
export function simulate(net: Netlist, input: Uint8Array): Verdict {
  if (input.length !== INPUT_LENGTH) throw new RangeError('bad input length');
  const w = new Uint8Array(FIRST_GATE + net.gates.length);
  for (let i = 0; i < INPUT_BITS; i++) w[i] = (input[i >> 3] >> (7 - (i & 7))) & 1;
  w[CONST1] = 1;
  const g = net.gates;
  for (let i = 0; i < g.length; i++) w[FIRST_GATE + i] = (w[g[i][0]] & w[g[i][1]]) ^ 1;
  return w[net.output] as Verdict;
}

/** Gas-free verdicts through real gates. */
export const netlistEngine: RuleEngine = {
  id: 'clause-nand-netlist-sim',
  kind: 'netlist-sim',
  async evaluate(template, _circuitId, input) {
    return simulate(netlistFor(template), input);
  },
};

/** Structural Verilog (one NAND per assign) for tools that read gate-level netlists. */
export function toVerilog(net: Netlist): string {
  const name = (w: number) => (w < INPUT_BITS ? `in[${w}]` : w === CONST0 ? "1'b0" : w === CONST1 ? "1'b1" : `n${w}`);
  const lines = [
    `// ${NETLIST_FORMAT} — Clause Template ${net.template}: ${net.rule}`,
    `// REFERENCE netlist generated by packages/core/scripts/gen-netlists.ts. Not the taped-out circuit.`,
    `// ${net.stats.nand} NAND2 gates, depth ${net.stats.depth}. in[0] is the MSB of input byte 0.`,
    `module clause_template_${net.template.toLowerCase()} (input wire [0:${INPUT_BITS - 1}] in, output wire verdict);`,
  ];
  net.gates.forEach(([a, b], g) => {
    lines.push(`  wire n${FIRST_GATE + g} = ~(${name(a)} & ${name(b)});`);
  });
  lines.push(`  assign verdict = ${name(net.output)};`, 'endmodule', '');
  return lines.join('\n');
}
