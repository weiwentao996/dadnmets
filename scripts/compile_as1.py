import json, re, os, sys

with open("/tmp/script_registry.json", "r", encoding="utf-8") as f:
    registry = json.load(f)

# ---------------- Tokenizer ----------------
TOKEN_SPEC = [
    ("COMMENT_BLOCK", r"/\*[\s\S]*?\*/"),
    ("COMMENT_LINE",  r"//[^\n]*"),
    ("WS",            r"\s+"),
    ("HEX",           r"0[xX][0-9a-fA-F]+"),
    ("NUMBER",        r"(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?"),
    ("STRING",        r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\''),
    ("OP3",           r"===|!==|>>>|<<=|>>="),
    ("OP2",           r"\+=|-=|\*=|/=|%=|&=|\|=|\^=|==|!=|<=|>=|\+\+|--|&&|\|\||<<|>>"),
    ("OP1",           r"[+\-*/%&|^!~<>?:=.,;()\[\]{}]"),
    ("IDENT",         r"[A-Za-z_$][A-Za-z0-9_$]*"),
]
MASTER_RE = re.compile("|".join(f"(?P<{n}>{p})" for n, p in TOKEN_SPEC))

KEYWORDS = {
    "var", "function", "if", "else", "while", "return", "break", "continue",
    "new", "tellTarget", "and", "or", "not"
}

def tokenize(code):
    tokens = []
    pos = 0
    n = len(code)
    while pos < n:
        m = MASTER_RE.match(code, pos)
        if not m:
            raise SyntaxError(f"Unexpected char {code[pos]!r} at {pos}: {code[max(0,pos-30):pos+30]}")
        kind = m.lastgroup
        val = m.group()
        pos = m.end()
        if kind in ("WS", "COMMENT_BLOCK", "COMMENT_LINE"):
            continue
        if kind == "IDENT":
            low = val.lower()
            if low == "and":
                tokens.append(("OP2", "&&"))
                continue
            elif low == "or":
                tokens.append(("OP2", "||"))
                continue
            elif low == "not":
                tokens.append(("OP1", "!"))
                continue
        tokens.append((kind, val))
    tokens.append(("EOF", ""))
    return tokens

def strip_wrapper(kind, code):
    s = code.strip()
    if kind in ("clip", "button"):
        # e.g. onClipEvent(enterFrame){ ... } or on(press){ ... }
        m = re.match(r"^(?:onClipEvent|on)\s*\([^)]*\)\s*\{([\s\S]*)\}\s*$", s)
        if m:
            return m.group(1)
    return s

# ---------------- Recursive-Descent Parser + TS Emitter ----------------
GLOBAL_CALLS = {
    "random":           lambda args: f"rt.random({args[0] if args else '0'})",
    "int":              lambda args: f"rt.toInt({args[0] if args else '0'})",
    "trace":            lambda args: f"rt.trace({', '.join(args)})",
    "geturl": lambda args: "rt.getURL(" + (args[0] if args else "\"\"") + ")",
    "stopallsounds":    lambda args: "rt.stopAllSounds()",
    "play":             lambda args: "tgt.play()",
    "stop":             lambda args: "tgt.stop()",
    "nextframe":        lambda args: "tgt.nextFrame()",
    "prevframe":        lambda args: "tgt.prevFrame()",
    "gotoandplay":      lambda args: f"tgt.gotoAndPlay({args[0] if args else '1'})",
    "gotoandstop":      lambda args: f"tgt.gotoAndStop({args[0] if args else '1'})",
    "attachmovie":      lambda args: f"tgt.attachMovie({', '.join(args)})",
    "removemovieclip":  lambda args: f"rt.removeMovieClip({args[0] if args else 'tgt'})",
    "swapdepths":       lambda args: f"tgt.swapDepths({args[0] if args else '0'})",
}

class Parser:
    def __init__(self, tokens, script_name):
        self.tokens = tokens
        self.pos = 0
        self.script_name = script_name
        # Stack of local variable sets (each is set of lowercase names; None for top-level frame scope)
        self.func_Stack = [None]

    def peek(self, offset=0):
        idx = min(len(self.tokens) - 1, self.pos + offset)
        return self.tokens[idx]

    def next(self):
        tok = self.tokens[self.pos]
        if self.pos < len(self.tokens) - 1:
            self.pos += 1
        return tok

    def match(self, kind=None, val=None):
        t = self.peek()
        if (kind is None or t[0] == kind) and (val is None or t[1] == val):
            return self.next()
        return None

    def expect(self, kind=None, val=None):
        t = self.next()
        if (kind is not None and t[0] != kind) or (val is not None and t[1] != val):
            raise SyntaxError(f"[{self.script_name}] Expected ({kind}, {val}), got {t} near {self.tokens[max(0,self.pos-5):self.pos+5]}")
        return t

    def is_local(self, ident_lower):
        locs = self.func_Stack[-1]
        return locs is not None and ident_lower in locs

    def local_js(self, ident_lower):
        return f"l_{ident_lower}"

    def parse_program(self):
        stmts = []
        while self.peek()[0] != "EOF":
            stmts.append(self.parse_stmt())
        return "\n".join(s for s in stmts if s)

    def parse_block_or_stmt(self):
        if self.match("OP1", "{"):
            stmts = []
            while not self.match("OP1", "}"):
                if self.peek()[0] == "EOF":
                    raise SyntaxError(f"[{self.script_name}] Unclosed '{{'")
                stmts.append(self.parse_stmt())
            return "{\n" + "\n".join(s for s in stmts if s) + "\n}"
        else:
            return "{\n" + self.parse_stmt() + "\n}"

    def parse_stmt(self):
        while self.match("OP1", ";"):
            pass
        t = self.peek()
        if t[0] == "EOF" or t == ("OP1", "}"):
            return ""

        if t == ("IDENT", "function"):
            return self.parse_function_decl()
        if t == ("IDENT", "var"):
            return self.parse_var_stmt()
        if t == ("IDENT", "if"):
            return self.parse_if_stmt()
        if t == ("IDENT", "while"):
            return self.parse_while_stmt()
        if t == ("IDENT", "return"):
            self.next()
            if self.peek()[0] == "EOF" or self.peek() in (("OP1", ";"), ("OP1", "}")):
                self.match("OP1", ";")
                return "return undefined;"
            expr = self.parse_expr()
            self.match("OP1", ";")
            return f"return {expr};"
        if t == ("IDENT", "break"):
            self.next()
            self.match("OP1", ";")
            return "break;"
        if t == ("IDENT", "continue"):
            self.next()
            self.match("OP1", ";")
            return "continue;"
        if t[0] == "IDENT" and t[1].lower() == "telltarget":
            return self.parse_tell_target()
        if t == ("OP1", "{"):
            return self.parse_block_or_stmt()

        expr = self.parse_expr()
        self.match("OP1", ";")
        return f"{expr};"

    def parse_function_decl(self):
        self.expect("IDENT", "function")
        fname = self.expect("IDENT")[1].lower()
        self.expect("OP1", "(")
        params = []
        if not self.match("OP1", ")"):
            while True:
                p = self.expect("IDENT")[1].lower()
                params.append(p)
                if self.match("OP1", ")"):
                    break
                self.expect("OP1", ",")

        # Pre-scan body tokens to collect all `var <ident>` declarations in this function (excluding nested functions)
        scan_idx = self.pos
        if self.tokens[scan_idx] != ("OP1", "{"):
            raise SyntaxError(f"[{self.script_name}] Expected '{{' for function {fname}")
        depth = 0
        local_vars = set(params)
        var_only = []
        nested_fn = 0
        i = scan_idx
        while i < len(self.tokens):
            tk = self.tokens[i]
            if tk == ("IDENT", "function") and i > scan_idx:
                # skip nested function block
                while i < len(self.tokens) and self.tokens[i] != ("OP1", "{"):
                    i += 1
                nd = 1
                i += 1
                while i < len(self.tokens) and nd > 0:
                    if self.tokens[i] == ("OP1", "{"): nd += 1
                    elif self.tokens[i] == ("OP1", "}"): nd -= 1
                    i += 1
                continue
            if tk == ("OP1", "{"):
                depth += 1
            elif tk == ("OP1", "}"):
                depth -= 1
                if depth == 0:
                    break
            elif tk == ("IDENT", "var") and depth >= 1:
                if i + 1 < len(self.tokens) and self.tokens[i + 1][0] == "IDENT":
                    vname = self.tokens[i + 1][1].lower()
                    if vname not in local_vars:
                        local_vars.add(vname)
                        var_only.append(vname)
            i += 1

        self.func_Stack.append(local_vars)
        body_code = self.parse_block_or_stmt()
        self.func_Stack.pop()

        param_decls = "\n".join(f"let l_{p}: any = args[{idx}]; void l_{p};" for idx, p in enumerate(params))
        var_decls = "\n".join(f"let l_{v}: any = undefined; void l_{v};" for v in var_only)
        return (
            f'rt.defFunc(tgt, "{fname}", function(recvMc: any, args: any[]): any {{\n'
            f'const defMc = tgt;\n'
            f'let self = rt.asMc(recvMc) ?? defMc; void self; void args;\n'
            f'let fnTgt = defMc;\n'
            f'{param_decls}\n'
            f'{var_decls}\n'
            f'{{ let tgt = fnTgt; void tgt;\n{body_code}\n}}\n'
            f'return undefined;\n'
            f'}});'
        )

    def parse_var_stmt(self):
        self.expect("IDENT", "var")
        parts = []
        while True:
            vname = self.expect("IDENT")[1].lower()
            init_expr = None
            if self.match("OP1", "="):
                init_expr = self.parse_assign()
            if self.is_local(vname):
                if init_expr is not None:
                    parts.append(f"{self.local_js(vname)} = {init_expr};")
            else:
                if init_expr is not None:
                    parts.append(f'rt.set(tgt, "{vname}", {init_expr});')
                else:
                    parts.append(f'rt.initVar(tgt, "{vname}");')
            if not self.match("OP1", ","):
                break
        self.match("OP1", ";")
        return " ".join(parts)

    def parse_if_stmt(self):
        self.expect("IDENT", "if")
        self.expect("OP1", "(")
        cond = self.parse_expr()
        self.expect("OP1", ")")
        then_b = self.parse_block_or_stmt()
        if self.match("IDENT", "else"):
            if self.peek() == ("IDENT", "if"):
                else_b = "{\n" + self.parse_if_stmt() + "\n}"
            else:
                else_b = self.parse_block_or_stmt()
            return f"if (rt.bool({cond})) {then_b} else {else_b}"
        return f"if (rt.bool({cond})) {then_b}"

    def parse_while_stmt(self):
        self.expect("IDENT", "while")
        self.expect("OP1", "(")
        cond = self.parse_expr()
        self.expect("OP1", ")")
        body = self.parse_block_or_stmt()
        return f"for (let _guard = 0; _guard < 10000 && rt.bool({cond}); _guard++) {body}"

    def parse_tell_target(self):
        self.next() # tellTarget
        self.expect("OP1", "(")
        target_expr = self.parse_expr()
        self.expect("OP1", ")")
        body = self.parse_block_or_stmt()
        return (
            f"{{\n"
            f"const _nextTgt = rt.resolveTarget(tgt, {target_expr});\n"
            f"if (_nextTgt) {{ let tgt = _nextTgt; void tgt;\n{body}\n}}\n}}"
        )

    # ---------------- Expressions (AST nodes -> TS code) ----------------
    def parse_expr(self):
        return self.emit(self.parse_assign_ast())

    def parse_assign(self):
        return self.emit(self.parse_assign_ast())

    def parse_assign_ast(self):
        left = self.parse_cond_ast()
        t = self.peek()
        if t[0] in ("OP1", "OP2") and t[1] in ("=", "+=", "-=", "*=", "/=", "%="):
            op = self.next()[1]
            right = self.parse_assign_ast()
            return ("assign", op, left, right)
        return left

    def parse_cond_ast(self):
        node = self.parse_or_ast()
        if self.match("OP1", "?"):
            t_ast = self.parse_assign_ast()
            self.expect("OP1", ":")
            f_ast = self.parse_assign_ast()
            return ("cond", node, t_ast, f_ast)
        return node

    def parse_or_ast(self):
        node = self.parse_and_ast()
        while self.match("OP2", "||"):
            right = self.parse_and_ast()
            node = ("logic", "||", node, right)
        return node

    def parse_and_ast(self):
        node = self.parse_eq_ast()
        while self.match("OP2", "&&"):
            right = self.parse_eq_ast()
            node = ("logic", "&&", node, right)
        return node

    def parse_eq_ast(self):
        node = self.parse_rel_ast()
        while True:
            t = self.peek()
            if t[0] in ("OP2", "OP3") and t[1] in ("==", "!=", "===", "!=="):
                op = self.next()[1]
                right = self.parse_rel_ast()
                node = ("eq", op, node, right)
            else:
                break
        return node

    def parse_rel_ast(self):
        node = self.parse_add_ast()
        while True:
            t = self.peek()
            if (t[0] == "OP1" and t[1] in ("<", ">")) or (t[0] == "OP2" and t[1] in ("<=", ">=")):
                op = self.next()[1]
                right = self.parse_add_ast()
                node = ("rel", op, node, right)
            else:
                break
        return node

    def parse_add_ast(self):
        node = self.parse_mul_ast()
        while self.peek()[0] == "OP1" and self.peek()[1] in ("+", "-"):
            op = self.next()[1]
            right = self.parse_mul_ast()
            node = ("bin", op, node, right)
        return node

    def parse_mul_ast(self):
        node = self.parse_unary_ast()
        while self.peek()[0] == "OP1" and self.peek()[1] in ("*", "/", "%"):
            op = self.next()[1]
            right = self.parse_unary_ast()
            node = ("bin", op, node, right)
        return node

    def parse_unary_ast(self):
        t = self.peek()
        if t[0] == "OP1" and t[1] in ("!", "-", "+"):
            op = self.next()[1]
            return ("unary", op, self.parse_unary_ast())
        if t[0] == "OP2" and t[1] in ("++", "--"):
            op = self.next()[1]
            return ("preinc", op, self.parse_unary_ast())
        if t == ("IDENT", "new"):
            self.next()
            cname = self.expect("IDENT")[1].lower()
            args = []
            if self.match("OP1", "("):
                if not self.match("OP1", ")"):
                    while True:
                        args.append(self.parse_assign_ast())
                        if self.match("OP1", ")"):
                            break
                        self.expect("OP1", ",")
            return ("new", cname, args)
        return self.parse_postfix_ast()

    def parse_postfix_ast(self):
        node = self.parse_primary_ast()
        while True:
            if self.match("OP1", "."):
                prop = self.expect("IDENT")[1].lower()
                node = ("prop", node, prop)
            elif self.match("OP1", "["):
                idx = self.parse_expr_ast_inner()
                self.expect("OP1", "]")
                node = ("index", node, idx)
            elif self.match("OP1", "("):
                args = []
                if not self.match("OP1", ")"):
                    while True:
                        args.append(self.parse_assign_ast())
                        if self.match("OP1", ")"):
                            break
                        self.expect("OP1", ",")
                node = ("call", node, args)
            elif self.peek()[0] == "OP2" and self.peek()[1] in ("++", "--"):
                op = self.next()[1]
                node = ("postinc", op, node)
            else:
                break
        return node

    def parse_expr_ast_inner(self):
        return self.parse_assign_ast()

    def parse_primary_ast(self):
        t = self.peek()
        if t[0] in ("NUMBER", "HEX"):
            return ("num", self.next()[1])
        if t[0] == "STRING":
            return ("str", self.next()[1])
        if self.match("OP1", "("):
            inner = self.parse_assign_ast()
            self.expect("OP1", ")")
            return ("paren", inner)
        if t[0] == "IDENT":
            raw = self.next()[1]
            return ("ident", raw.lower())
        raise SyntaxError(f"[{self.script_name}] Unexpected token {t} at {self.pos}")

    # ---------------- AST Code Emitter ----------------
    def emit(self, node):
        kind = node[0]
        if kind == "num":
            return node[1]
        if kind == "str":
            return node[1]
        if kind == "paren":
            return f"({self.emit(node[1])})"
        if kind == "ident":
            nm = node[1]
            if nm == "true": return "true"
            if nm == "false": return "false"
            if nm == "undefined": return "undefined"
            if nm == "null": return "undefined" # Note: in AS1 `NULL` is uppercase -> "null" here! Wait: check lowercase `null` vs `NULL`!
            if nm == "this": return "self"
            if nm == "_root": return "rt.root"
            if nm == "_parent": return "tgt._parent"
            if nm == "math": return "rt.Math"
            if nm == "key": return "rt.Key"
            if self.is_local(nm):
                return self.local_js(nm)
            return f'rt.get(tgt, "{nm}")'

        if kind == "prop":
            obj_code = self.emit(node[1])
            prop = node[2]
            return f'rt.get({obj_code}, "{prop}")'

        if kind == "index":
            obj_code = self.emit(node[1])
            idx_code = self.emit(node[2])
            return f'rt.get({obj_code}, {idx_code})'

        if kind == "new":
            cname, args = node[1], [self.emit(a) for a in node[2]]
            if cname == "sound":
                return f"rt.createSound({args[0] if args else 'tgt'})"
            if cname == "color":
                return f"rt.createColor({args[0] if args else 'tgt'})"
            return "rt.createObject()"

        if kind == "call":
            callee, args = node[1], [self.emit(a) for a in node[2]]
            if callee[0] == "ident":
                fn = callee[1]
                if fn in GLOBAL_CALLS and not self.is_local(fn):
                    return GLOBAL_CALLS[fn](args)
                if self.is_local(fn):
                    return f"rt.callFn({self.local_js(fn)}, tgt, [{', '.join(args)}])"
                return f'rt.call(tgt, "{fn}", [{", ".join(args)}])'
            if callee[0] == "prop":
                obj_code = self.emit(callee[1])
                prop = callee[2]
                return f'rt.callProp({obj_code}, "{prop}", [{", ".join(args)}])'
            if callee[0] == "index":
                obj_code = self.emit(callee[1])
                idx_code = self.emit(callee[2])
                return f'rt.callProp({obj_code}, {idx_code}, [{", ".join(args)}])'
            return f"rt.callFn({self.emit(callee)}, tgt, [{', '.join(args)}])"

        if kind == "unary":
            op, sub = node[1], self.emit(node[2])
            if op == "!":
                return f"(!rt.bool({sub}))"
            if op == "-":
                return f"(-rt.num({sub}))"
            return f"(+rt.num({sub}))"

        if kind in ("preinc", "postinc"):
            op, target = node[1], node[2]
            delta = "1" if op == "++" else "-1"
            is_post = (kind == "postinc")
            return self.emit_inc(target, delta, is_post)

        if kind == "bin":
            op, l, r = node[1], self.emit(node[2]), self.emit(node[3])
            if op == "+":
                return f"rt.add({l}, {r})"
            if op == "-":
                return f"(rt.num({l}) - rt.num({r}))"
            if op == "*":
                return f"(rt.num({l}) * rt.num({r}))"
            if op == "/":
                return f"(rt.num({l}) / rt.num({r}))"
            if op == "%":
                return f"(rt.num({l}) % rt.num({r}))"

        if kind == "rel":
            op, l, r = node[1], self.emit(node[2]), self.emit(node[3])
            return f"(rt.num({l}) {op} rt.num({r}))"

        if kind == "eq":
            op, l, r = node[1], self.emit(node[2]), self.emit(node[3])
            if op in ("==", "==="):
                return f"rt.eq({l}, {r})"
            else:
                return f"(!rt.eq({l}, {r}))"

        if kind == "logic":
            op, l, r = node[1], self.emit(node[2]), self.emit(node[3])
            if op == "&&":
                return f"(rt.bool({l}) && rt.bool({r}))"
            else:
                return f"(rt.bool({l}) || rt.bool({r}))"

        if kind == "cond":
            return f"(rt.bool({self.emit(node[1])}) ? {self.emit(node[2])} : {self.emit(node[3])})"

        if kind == "assign":
            op, lhs, rhs = node[1], node[2], self.emit(node[3])
            return self.emit_assign(op, lhs, rhs)

        raise SyntaxError(f"Unhandled AST node {node}")

    def emit_assign(self, op, lhs, rhs_code):
        def apply_op(cur_code):
            if op == "=": return rhs_code
            if op == "+=": return f"rt.add({cur_code}, {rhs_code})"
            base = op[0]
            return f"(rt.num({cur_code}) {base} rt.num({rhs_code}))"

        if lhs[0] == "ident":
            nm = lhs[1]
            if self.is_local(nm):
                var_c = self.local_js(nm)
                if op == "=":
                    return f"({var_c} = {rhs_code})"
                return f"({var_c} = {apply_op(var_c)})"
            if op == "=":
                return f'rt.set(tgt, "{nm}", {rhs_code})'
            return f"rt.updateProp(tgt, \"{nm}\", \"{op}\", {rhs_code})"

        if lhs[0] == "prop":
            obj_c = self.emit(lhs[1])
            prop = lhs[2]
            if op == "=":
                return f'rt.set({obj_c}, "{prop}", {rhs_code})'
            return f'rt.updateProp({obj_c}, "{prop}", "{op}", {rhs_code})'

        if lhs[0] == "index":
            obj_c = self.emit(lhs[1])
            idx_c = self.emit(lhs[2])
            if op == "=":
                return f'rt.set({obj_c}, {idx_c}, {rhs_code})'
            return f'rt.updateProp({obj_c}, {idx_c}, "{op}", {rhs_code})'

        raise SyntaxError(f"[{self.script_name}] Invalid assignment target {lhs}")

    def emit_inc(self, target, delta, is_post):
        if target[0] == "ident":
            nm = target[1]
            if self.is_local(nm):
                vc = self.local_js(nm)
                if is_post:
                    return f"rt.postIncLocal(() => {vc}, (_v) => ({vc} = _v), {delta})"
                return f"({vc} = rt.num({vc}) + ({delta}))"
            return f'rt.incProp(tgt, "{nm}", {delta}, {"true" if is_post else "false"})'
        if target[0] == "prop":
            return f'rt.incProp({self.emit(target[1])}, "{target[2]}", {delta}, {"true" if is_post else "false"})'
        if target[0] == "index":
            return f'rt.incProp({self.emit(target[1])}, {self.emit(target[2])}, {delta}, {"true" if is_post else "false"})'
        raise SyntaxError(f"[{self.script_name}] Invalid inc target {target}")

out_lines = [
    "// AUTO-GENERATED FROM DECOMPILED SWF SCRIPTS (568 FILES) — DO NOT EDIT MANUALLY",
    "/* eslint-disable */",
    "import type { SwfRuntime } from './SwfRuntime';",
    "",
    "export type CompiledScriptFn = (rt: SwfRuntime, self: any, tgt: any) => void;",
    "",
    "export const COMPILED_SCRIPTS: Record<number, CompiledScriptFn> = {",
]

errors = []
for sid, kind, path, src in registry:
    try:
        clean = strip_wrapper(kind, src)
        toks = tokenize(clean)
        p = Parser(toks, path)
        ts_body = p.parse_program()
        out_lines.append(f"  // [{sid}] ({kind}) {path}")
        out_lines.append(f"  {sid}: function(rt: SwfRuntime, self: any, tgt: any): void {{\n    void rt; void self; void tgt;")
        if ts_body.strip():
            for ln in ts_body.splitlines():
                out_lines.append("    " + ln)
        out_lines.append("  },")
    except Exception as e:
        errors.append((sid, path, str(e)))

out_lines.append("};")
os.makedirs("dadnmets/src/swf", exist_ok=True)
with open("dadnmets/src/swf/compiledScripts.ts", "w", encoding="utf-8") as f:
    f.write("\n".join(out_lines) + "\n")

print(f"Compiled {len(registry) - len(errors)}/{len(registry)} scripts to compiledScripts.ts. Errors: {len(errors)}")
for err in errors[:10]:
    print("  ERR:", err)
if errors:
    sys.exit(1)
