const SINGLE_QUOTES = /['‘’‚‛]/;
const DOUBLE_QUOTES = /["“”„]/;
const NAME_CHAR = /[A-Za-z0-9_]/;
const TOKEN_START_BEFORE = /[\s;({|]/;
const SCOPES = new Set(["env", "global", "script", "local", "private", "using", "variable"]);
const AUTOMATIC = new Set([
  "_", "true", "false", "null", "lastexitcode", "psscriptroot", "pscommandpath", "psboundparameters", "myinvocation", "pid", "matches", "psversiontable",
  "args", "error", "input", "this", "psitem", "host", "executioncontext", "pwd", "home", "pshome", "shellid", "stacktrace", "ofs", "event", "eventargs", "sender",
  "erroractionpreference", "progresspreference", "verbosepreference", "warningpreference", "debugpreference", "informationpreference", "confirmpreference",
]);
const KEYWORDS = new Set(["if", "elseif", "else", "foreach", "for", "while", "do", "until", "switch", "try", "catch", "finally", "function", "filter", "param", "return", "exit", "break", "continue", "throw", "trap", "in", "begin", "process", "end", "data", "class", "enum", "using"]);
const KNOWN_COMMANDS = new Set(
  [
    "Add-Content", "Add-Type", "Clear-Content", "ConvertTo-SecureString", "Copy-Item", "Disable-LocalUser", "Enable-LocalUser", "ForEach-Object", "Get-Acl", "Get-ChildItem",
    "Get-CimInstance", "Get-Content", "Get-Date", "Get-Item", "Get-ItemProperty", "Get-LocalGroupMember", "Get-LocalUser", "Get-Process", "Get-ScheduledTask",
    "Get-ScheduledTaskInfo", "Invoke-CimMethod", "Invoke-Expression", "Join-Path", "Measure-Object", "Move-Item", "New-Item", "New-ItemProperty", "New-LocalUser",
    "New-Object", "New-ScheduledTaskAction", "New-ScheduledTaskSettingsSet", "New-ScheduledTaskTrigger", "New-TimeSpan", "Out-File", "Out-Null", "Register-ScheduledTask",
    "Remove-CimInstance", "Remove-Item", "Remove-ItemProperty", "Remove-LocalUser", "Select-Object", "Set-Acl", "Set-Content", "Set-Item", "Set-ItemProperty",
    "Set-LocalUser", "Set-StrictMode", "Sort-Object", "Split-Path", "Start-Process", "Start-ScheduledTask", "Start-Sleep", "Stop-Process", "Stop-ScheduledTask",
    "Tee-Object", "Test-Path", "Unregister-ScheduledTask", "Wait-Process", "Where-Object", "Write-Error", "Write-Host", "Write-Output", "Write-Warning",
    "where", "foreach", "select", "sort", "measure", "echo", "cmd.exe", "robocopy.exe", "icacls.exe", "powershell.exe", "git", "node",
  ].map((name) => name.toLowerCase()),
);
const OUTPUT_VARIABLE = /-(?:OutVariable|ErrorVariable|WarningVariable|InformationVariable|PipelineVariable|ov|ev|wv|iv|pv)\s*:?\s*['"]?\+?([A-Za-z_][A-Za-z0-9_]*)/gi;
const PARAMETER_LIST_START = /\b(?:function\s+[\w-]+\s*|param\s*)\(/gi;
const COMMAND_START = /(^|[;{|&=]|(?<![\w-])\()[ \t]*([A-Za-z_][\w.-]*)(?![\w.-])(?!\s*=(?!=))/gm;
const COMMAND_NAME = /(?<![\w$.:\-\[\\/])([A-Za-z]+-[A-Za-z]+)(?![\w-])/g;
const anyCase = (word: string) => word.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
const OPERATOR_NAMES = ["and", "or", "xor", "not", "eq", "ne", "lt", "le", "gt", "ge", "like", "notlike", "match", "notmatch", "contains", "notcontains", "in", "notin", "is", "isnot", "band", "bor"];
const CLOSER: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
const IN_DOUBLE_QUOTES = '"';
const COMMAND_THEN_OPERATOR = new RegExp(`\\b([A-Z][a-z]+-[A-Z][A-Za-z]+)\\b[^()\\r\\n;{}|]*?\\s-(?:${OPERATOR_NAMES.map(anyCase).join("|")})\\b`, "g");
const SIMPLIFIED_SYNTAX_COMMANDS = new Set(["where-object"]);
const ELSE_IF = /\belse\s+if\b/i;
const TERNARY = /\s\?\s[^\r\n]*\s:\s/;
const NEWER_THAN_5_1 = /&&|\|\||\?\?|\?\./;

interface Scan {
  problems: string[];
  code: string;
}

function lineOf(text: string, at: number): number {
  return text.slice(0, at).split("\n").length;
}

function scan(script: string): Scan {
  const problems: string[] = [];
  const code = script.split("");
  const used = new Map<string, number>();
  const defined = new Set<string>();
  const stack: string[] = [];
  for (const list of parameterLists(script)) {
    for (const parameter of list.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)/g)) defined.add(parameter[1]!.toLowerCase());
  }
  for (const output of script.matchAll(OUTPUT_VARIABLE)) defined.add(output[1]!.toLowerCase());
  const problem = (at: number, text: string) => problems.push(`line ${lineOf(script, at)}: ${text}`);
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (code[k] !== "\n" && code[k] !== "\r") code[k] = " ";
  };

  const isDefinition = (start: number, end: number): boolean => {
    const after = script.slice(end).match(/^(\s*,\s*\$[A-Za-z_][A-Za-z0-9_]*)*\s*(\+\+|--|[+\-*/]?=(?!=))/);
    if (after) return true;
    if (script[start - 1] === "]" && /^\s*[,)]/.test(script.slice(end))) return true;
    return /foreach\s*\(\s*$/i.test(script.slice(Math.max(0, start - 20), start));
  };

  const record = (name: string, start: number, end: number, inDouble: boolean) => {
    const lower = name.toLowerCase();
    if (!inDouble && isDefinition(start, end)) defined.add(lower);
    else if (!used.has(lower)) used.set(lower, start);
  };

  const variable = (at: number, inDouble: boolean): number => {
    const next = script[at + 1] ?? "";
    if (next === "(") {
      stack.push(")");
      return at + 2;
    }
    if (next === "{") {
      const end = script.indexOf("}", at + 2);
      if (end < 0) {
        problem(at, "unclosed ${ variable");
        return script.length;
      }
      const inner = script.slice(at + 2, end);
      blank(at + 2, end);
      const colon = inner.indexOf(":");
      if (colon < 0) record(inner, at, end + 1, inDouble);
      else if (!SCOPES.has(inner.slice(0, colon).toLowerCase())) problem(at, `\${${inner}} reads a variable on drive ${inner.slice(0, colon)}`);
      return end + 1;
    }
    let end = at + 1;
    while (end < script.length && NAME_CHAR.test(script[end]!)) end++;
    if (end === at + 1) return at + 1;
    const name = script.slice(at + 1, end);
    if (script[end] === ":" && script[end + 1] !== ":") {
      if (!NAME_CHAR.test(script[end + 1] ?? "")) {
        problem(at, `"$${name}:" is followed by "${script[end + 1] ?? ""}", so PowerShell cannot parse it; write \${${name}}:`);
        return end + 1;
      }
      if (!SCOPES.has(name.toLowerCase())) problem(at, `"$${name}:..." reads a variable on a drive called ${name}; write \${${name}}:`);
      let scoped = end + 1;
      while (scoped < script.length && NAME_CHAR.test(script[scoped]!)) scoped++;
      return scoped;
    }
    record(name, at, end, inDouble);
    return end;
  };

  let i = 0;
  while (i < script.length) {
    const c = script[i]!;
    if (stack[stack.length - 1] === IN_DOUBLE_QUOTES) {
      if (c === "`") {
        blank(i, i + 2);
        i += 2;
      } else if (DOUBLE_QUOTES.test(c)) {
        if (DOUBLE_QUOTES.test(script[i + 1] ?? "")) {
          blank(i, i + 2);
          i += 2;
        } else {
          stack.pop();
          i++;
        }
      } else if (c === "$") {
        i = variable(i, true);
      } else {
        blank(i, i + 1);
        i++;
      }
      continue;
    }
    if (c === "`") {
      i += 2;
      continue;
    }
    if (c === "@" && (SINGLE_QUOTES.test(script[i + 1] ?? "") || DOUBLE_QUOTES.test(script[i + 1] ?? ""))) {
      const quote = script[i + 1]!;
      if (!/^[ \t]*\r?\n/.test(script.slice(i + 2))) problem(i, "a here-string opener must end its line");
      if (DOUBLE_QUOTES.test(quote)) problem(i, "double-quoted here-strings are not checked by this lint; use a single-quoted one");
      const terminator = new RegExp(`\\n${quote}@`);
      const found = terminator.exec(script.slice(i + 2));
      if (!found) {
        problem(i, "here-string is never closed");
        return { problems, code: code.join("") };
      }
      const end = i + 2 + found.index + found[0].length;
      blank(i + 2, end - 2);
      i = end;
      continue;
    }
    if (SINGLE_QUOTES.test(c)) {
      let end = i + 1;
      while (end < script.length) {
        if (SINGLE_QUOTES.test(script[end]!)) {
          if (SINGLE_QUOTES.test(script[end + 1] ?? "")) {
            end += 2;
            continue;
          }
          break;
        }
        end++;
      }
      if (end >= script.length) {
        problem(i, "single-quoted string is never closed");
        return { problems, code: code.join("") };
      }
      blank(i + 1, end);
      i = end + 1;
      continue;
    }
    if (DOUBLE_QUOTES.test(c)) {
      stack.push(IN_DOUBLE_QUOTES);
      i++;
      continue;
    }
    if ((c === "#" && (i === 0 || TOKEN_START_BEFORE.test(script[i - 1]!))) || (c === "<" && script[i + 1] === "#")) {
      problem(i, "a comment in the generated script");
      const end = script.indexOf("\n", i);
      i = end < 0 ? script.length : end;
      continue;
    }
    if (c === "$") {
      i = variable(i, false);
      continue;
    }
    if (c in CLOSER) {
      stack.push(CLOSER[c]!);
    } else if (c === ")" || c === "}" || c === "]") {
      const expected = stack.pop();
      if (expected !== c) problem(i, `"${c}" closes ${expected === undefined ? "nothing" : `a block that needs "${expected}"`}`);
    }
    i++;
  }
  if (stack.length > 0) problems.push(`unclosed at the end: ${stack.join(" ")}`);
  for (const [name, at] of used) {
    if (!AUTOMATIC.has(name) && !defined.has(name)) problem(at, `$${name} is read but never set, which Set-StrictMode turns into an error`);
  }
  return { problems, code: code.join("") };
}

function callsWithParentheses(code: string): string[] {
  const names = [...code.matchAll(/\bfunction\s+([A-Za-z][\w-]*)/g)].map((match) => match[1]!);
  return names.flatMap((name) => {
    const call = new RegExp(`(?<!function\\s)(?<![\\w.-])${name.replace(/-/g, "\\-")}\\(`, "g");
    return [...code.matchAll(call)].map((match) => `line ${lineOf(code, match.index!)}: ${name}( calls a PowerShell function like a method; pass arguments with spaces`);
  });
}

function parameterLists(script: string): string[] {
  return [...script.matchAll(PARAMETER_LIST_START)].map((start) => {
    const open = start.index! + start[0].length;
    let depth = 1;
    let at = open;
    for (; at < script.length && depth > 0; at++) {
      if (script[at] === "(") depth++;
      if (script[at] === ")") depth--;
    }
    return script.slice(open, at - 1);
  });
}

function undefinedCommands(code: string): string[] {
  const defined = new Set([...code.matchAll(/\bfunction\s+([A-Za-z][\w-]*)/g)].map((match) => match[1]!.toLowerCase()));
  const known = (name: string) => defined.has(name.toLowerCase()) || KNOWN_COMMANDS.has(name.toLowerCase()) || KEYWORDS.has(name.toLowerCase());
  const found = new Map<string, number>();
  for (const match of code.matchAll(COMMAND_START)) if (!known(match[2]!) && !found.has(match[2]!)) found.set(match[2]!, match.index!);
  for (const match of code.matchAll(COMMAND_NAME)) if (!known(match[1]!) && !found.has(match[1]!)) found.set(match[1]!, match.index!);
  return [...found].map(([name, at]) => `line ${lineOf(code, at)}: ${name} is not a function in this script nor a known cmdlet, alias or program`);
}

function lineTraps(code: string): string[] {
  return code.split("\n").flatMap((text, index) => {
    const found: string[] = [];
    const operatorAfterCommand = [...text.matchAll(COMMAND_THEN_OPERATOR)].some((match) => !SIMPLIFIED_SYNTAX_COMMANDS.has(match[1]!.toLowerCase()));
    if (operatorAfterCommand) found.push(`line ${index + 1}: an operator after a command is read as its parameter; wrap the command in parentheses`);
    if (NEWER_THAN_5_1.test(text) || TERNARY.test(text)) found.push(`line ${index + 1}: syntax Windows PowerShell 5.1 does not have`);
    if (ELSE_IF.test(text)) found.push(`line ${index + 1}: "else if" does not parse in PowerShell; write elseif`);
    return found;
  });
}

export function lintPowerShell(script: string): string[] {
  const { problems, code } = scan(script);
  return [...problems, ...callsWithParentheses(code), ...undefinedCommands(code), ...lineTraps(code)];
}
