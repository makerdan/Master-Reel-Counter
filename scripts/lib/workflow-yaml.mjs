function setOwnProperty(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function syntaxError(fileLabel, lineNumber, message) {
  return new SyntaxError(`YAML syntax error in ${fileLabel}:${lineNumber}: ${message}`);
}

function countIndent(raw, fileLabel, lineNumber) {
  let index = 0;
  while (index < raw.length) {
    const ch = raw[index];
    if (ch === " ") {
      index += 1;
    } else if (ch === "\t") {
      throw syntaxError(fileLabel, lineNumber, "tabs are not allowed for indentation");
    } else {
      break;
    }
  }
  return index;
}

function isBlankOrComment(raw) {
  const trimmed = raw.trimStart();
  return trimmed.length === 0 || trimmed.startsWith("#");
}

function isSequenceItem(trimmed) {
  return trimmed === "-" || trimmed.startsWith("- ") || trimmed.startsWith("-\t");
}

function stripInlineComment(text) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inDouble) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") {
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "#" && (i === 0 || text[i - 1] === " " || text[i - 1] === "\t")) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text.trimEnd();
}

function parseDoubleQuoted(text, fileLabel, lineNumber, { allowTrailing = false } = {}) {
  let value = "";
  let i = 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      const rest = text.slice(i + 1);
      if (!allowTrailing) {
        const trimmedRest = rest.trimStart();
        if (trimmedRest.length > 0 && !(rest.length > trimmedRest.length && trimmedRest.startsWith("#"))) {
          throw syntaxError(fileLabel, lineNumber, `unexpected content after closing double quote: ${trimmedRest}`);
        }
      }
      return { value, endIndex: i + 1 };
    }
    if (ch === "\\") {
      if (i + 1 >= text.length) {
        throw syntaxError(fileLabel, lineNumber, "unterminated escape sequence in double-quoted string");
      }
      const next = text[i + 1];
      switch (next) {
        case '"': value += '"'; i += 2; break;
        case "\\": value += "\\"; i += 2; break;
        case "/": value += "/"; i += 2; break;
        case "n": value += "\n"; i += 2; break;
        case "r": value += "\r"; i += 2; break;
        case "t": value += "\t"; i += 2; break;
        case "b": value += "\b"; i += 2; break;
        case "f": value += "\f"; i += 2; break;
        case "0": value += "\0"; i += 2; break;
        case "x": {
          const hex = text.slice(i + 2, i + 4);
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
            throw syntaxError(fileLabel, lineNumber, `invalid \\x escape sequence in double-quoted string`);
          }
          value += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
          break;
        }
        case "u": {
          const hex = text.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            throw syntaxError(fileLabel, lineNumber, `invalid \\u escape sequence in double-quoted string`);
          }
          value += String.fromCharCode(Number.parseInt(hex, 16));
          i += 6;
          break;
        }
        default:
          throw syntaxError(fileLabel, lineNumber, `unknown escape sequence \\${next} in double-quoted string`);
      }
      continue;
    }
    value += ch;
    i += 1;
  }
  throw syntaxError(fileLabel, lineNumber, "unterminated double-quoted string");
}

function parseSingleQuoted(text, fileLabel, lineNumber, { allowTrailing = false } = {}) {
  let value = "";
  let i = 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") {
      if (text[i + 1] === "'") {
        value += "'";
        i += 2;
        continue;
      }
      const rest = text.slice(i + 1);
      if (!allowTrailing) {
        const trimmedRest = rest.trimStart();
        if (trimmedRest.length > 0 && !(rest.length > trimmedRest.length && trimmedRest.startsWith("#"))) {
          throw syntaxError(fileLabel, lineNumber, `unexpected content after closing single quote: ${trimmedRest}`);
        }
      }
      return { value, endIndex: i + 1 };
    }
    value += ch;
    i += 1;
  }
  throw syntaxError(fileLabel, lineNumber, "unterminated single-quoted string");
}

function parsePlainScalar(raw) {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null" || raw === "~") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) {
    return Number(raw);
  }
  return raw;
}

function splitFlowTopLevel(inner, fileLabel, lineNumber) {
  const parts = [];
  let start = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (inDouble) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (inner[i + 1] === "'") {
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "[") {
      depthBracket += 1;
    } else if (ch === "]") {
      depthBracket -= 1;
      if (depthBracket < 0) {
        throw syntaxError(fileLabel, lineNumber, "unmatched ']' in flow collection");
      }
    } else if (ch === "{") {
      depthBrace += 1;
    } else if (ch === "}") {
      depthBrace -= 1;
      if (depthBrace < 0) {
        throw syntaxError(fileLabel, lineNumber, "unmatched '}' in flow collection");
      }
    } else if (ch === "," && depthBracket === 0 && depthBrace === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }

  if (inSingle || inDouble) {
    throw syntaxError(fileLabel, lineNumber, "unterminated quoted string in flow collection");
  }
  if (depthBracket !== 0 || depthBrace !== 0) {
    throw syntaxError(fileLabel, lineNumber, "unterminated flow collection");
  }

  parts.push(inner.slice(start));
  return parts;
}

function parseFlowSequence(text, fileLabel, lineNumber) {
  if (!text.endsWith("]")) {
    throw syntaxError(fileLabel, lineNumber, "unterminated flow sequence");
  }
  const inner = text.slice(1, -1).trim();
  if (inner.length === 0) return [];
  const parts = splitFlowTopLevel(inner, fileLabel, lineNumber);
  const items = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i].trim();
    if (part.length === 0) {
      if (i === parts.length - 1) break;
      throw syntaxError(fileLabel, lineNumber, "empty element in flow sequence");
    }
    items.push(parseInlineValue(part, fileLabel, lineNumber));
  }
  return items;
}

function parseFlowMapping(text, fileLabel, lineNumber) {
  if (!text.endsWith("}")) {
    throw syntaxError(fileLabel, lineNumber, "unterminated flow mapping");
  }
  const inner = text.slice(1, -1).trim();
  const obj = {};
  if (inner.length === 0) return obj;
  const parts = splitFlowTopLevel(inner, fileLabel, lineNumber);
  const seen = new Set();
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i].trim();
    if (part.length === 0) {
      if (i === parts.length - 1) break;
      throw syntaxError(fileLabel, lineNumber, "empty entry in flow mapping");
    }
    const parsed = parseMappingLine(part, fileLabel, lineNumber);
    if (!parsed) {
      throw syntaxError(fileLabel, lineNumber, `invalid flow mapping entry: ${part}`);
    }
    if (seen.has(parsed.key)) {
      throw syntaxError(fileLabel, lineNumber, `duplicate mapping key "${parsed.key}"`);
    }
    seen.add(parsed.key);
    setOwnProperty(obj, parsed.key, parsed.hasValue ? parsed.inlineValue : null);
  }
  return obj;
}

function parseInlineValue(rawValue, fileLabel, lineNumber) {
  const trimmed = rawValue.trimStart();
  if (trimmed.startsWith('"')) {
    return parseDoubleQuoted(trimmed, fileLabel, lineNumber).value;
  }
  if (trimmed.startsWith("'")) {
    return parseSingleQuoted(trimmed, fileLabel, lineNumber).value;
  }
  const withoutComment = stripInlineComment(trimmed);
  if (withoutComment.startsWith("[")) {
    return parseFlowSequence(withoutComment, fileLabel, lineNumber);
  }
  if (withoutComment.startsWith("{")) {
    return parseFlowMapping(withoutComment, fileLabel, lineNumber);
  }
  return parsePlainScalar(withoutComment);
}

function parseBlockScalarHeader(rawValue, fileLabel, lineNumber) {
  const withoutComment = stripInlineComment(rawValue.trimStart());
  if (!withoutComment.startsWith("|") && !withoutComment.startsWith(">")) {
    return null;
  }
  const match = withoutComment.match(/^([|>])(?:([+-])([1-9])?|([1-9])([+-])?)?$/);
  if (!match) {
    throw syntaxError(fileLabel, lineNumber, `invalid block scalar header: ${withoutComment}`);
  }
  return {
    style: match[1],
    chomp: match[2] ?? match[5] ?? "clip",
    explicitIndent: match[3] ? Number(match[3]) : match[4] ? Number(match[4]) : null,
  };
}

function findPlainKeySeparator(text) {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === ":") {
      const next = text[i + 1];
      if (next === undefined || next === " " || next === "\t") {
        return i;
      }
    }
  }
  return -1;
}

function parseMappingLine(trimmed, fileLabel, lineNumber) {
  let key;
  let rest;

  if (trimmed.startsWith('"')) {
    const quoted = parseDoubleQuoted(trimmed, fileLabel, lineNumber, { allowTrailing: true });
    const afterKey = trimmed.slice(quoted.endIndex).trimStart();
    if (!afterKey.startsWith(":")) {
      return null;
    }
    const afterColon = afterKey.slice(1);
    if (afterColon.length > 0 && afterColon[0] !== " " && afterColon[0] !== "\t") {
      return null;
    }
    key = quoted.value;
    rest = afterColon;
  } else if (trimmed.startsWith("'")) {
    const quoted = parseSingleQuoted(trimmed, fileLabel, lineNumber, { allowTrailing: true });
    const afterKey = trimmed.slice(quoted.endIndex).trimStart();
    if (!afterKey.startsWith(":")) {
      return null;
    }
    const afterColon = afterKey.slice(1);
    if (afterColon.length > 0 && afterColon[0] !== " " && afterColon[0] !== "\t") {
      return null;
    }
    key = quoted.value;
    rest = afterColon;
  } else {
    const colonIndex = findPlainKeySeparator(trimmed);
    if (colonIndex === -1) {
      return null;
    }
    key = trimmed.slice(0, colonIndex).trimEnd();
    if (key.length === 0) {
      throw syntaxError(fileLabel, lineNumber, "empty mapping key");
    }
    rest = trimmed.slice(colonIndex + 1);
  }

  const trimmedRest = rest.trimStart();
  if (trimmedRest.length === 0 || trimmedRest.startsWith("#")) {
    return { key, hasValue: false, blockScalarHeader: null, inlineValue: null };
  }

  const blockScalarHeader = parseBlockScalarHeader(trimmedRest, fileLabel, lineNumber);
  if (blockScalarHeader) {
    return { key, hasValue: true, blockScalarHeader, inlineValue: null };
  }

  return {
    key,
    hasValue: true,
    blockScalarHeader: null,
    inlineValue: parseInlineValue(trimmedRest, fileLabel, lineNumber),
  };
}

export function parseWorkflowYaml(source, fileLabel = "<yaml>") {
  if (typeof source !== "string") {
    throw new TypeError("YAML source must be a string");
  }
  const normalized = source.replace(/\r\n/g, "\n");
  if (normalized.includes("\r")) {
    throw syntaxError(fileLabel, 1, "unexpected carriage return (CR) without LF");
  }

  const lines = normalized.split("\n");
  let index = 0;

  function skipBlankAndComments() {
    while (index < lines.length && isBlankOrComment(lines[index])) {
      index += 1;
    }
  }

  function peekNextContentLine() {
    let cursor = index;
    while (cursor < lines.length && isBlankOrComment(lines[cursor])) {
      cursor += 1;
    }
    if (cursor >= lines.length) return null;
    const raw = lines[cursor];
    const lineNumber = cursor + 1;
    const indent = countIndent(raw, fileLabel, lineNumber);
    return { cursor, lineNumber, raw, indent, trimmed: raw.slice(indent) };
  }

  function parseBlockScalar(header, parentIndent) {
    let contentIndent = header.explicitIndent !== null ? parentIndent + header.explicitIndent : null;
    let maxLeadingBlankSpaces = 0;
    const bodyLines = [];

    while (index < lines.length) {
      const raw = lines[index];
      const lineNumber = index + 1;

      if (raw.trim().length === 0) {
        if (raw.includes("\t")) {
          const tabIndex = raw.indexOf("\t");
          if (contentIndent === null || tabIndex < contentIndent) {
            throw syntaxError(fileLabel, lineNumber, "tabs are not allowed in block scalar indentation");
          }
        }
        if (contentIndent === null) {
          maxLeadingBlankSpaces = Math.max(maxLeadingBlankSpaces, raw.length);
          bodyLines.push({ blank: true, text: "" });
        } else {
          bodyLines.push({ blank: true, text: raw.length > contentIndent ? raw.slice(contentIndent) : "" });
        }
        index += 1;
        continue;
      }

      let leadingSpaces = 0;
      while (leadingSpaces < raw.length && raw[leadingSpaces] === " ") {
        leadingSpaces += 1;
      }
      const hasLeadingTab = raw[leadingSpaces] === "\t";

      if (contentIndent === null) {
        if (leadingSpaces <= parentIndent) {
          if (hasLeadingTab && leadingSpaces < parentIndent) {
            throw syntaxError(fileLabel, lineNumber, "tabs are not allowed for indentation");
          }
          break;
        }
        if (hasLeadingTab) {
          throw syntaxError(fileLabel, lineNumber, "tabs are not allowed in block scalar indentation");
        }
        contentIndent = leadingSpaces;
        if (maxLeadingBlankSpaces > contentIndent) {
          throw syntaxError(
            fileLabel,
            lineNumber,
            `leading blank line in block scalar has more spaces (${maxLeadingBlankSpaces}) than content indentation (${contentIndent})`,
          );
        }
      } else {
        if (leadingSpaces <= parentIndent && !hasLeadingTab) {
          break;
        }
        if (leadingSpaces < contentIndent) {
          if (hasLeadingTab) {
            throw syntaxError(fileLabel, lineNumber, "tabs are not allowed in block scalar indentation");
          }
          throw syntaxError(
            fileLabel,
            lineNumber,
            `invalid block scalar indentation (expected at least ${contentIndent}, got ${leadingSpaces})`,
          );
        }
      }

      bodyLines.push({ blank: false, text: raw.slice(contentIndent) });
      index += 1;
    }

    let trailingBlankCount = 0;
    while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].blank) {
      bodyLines.pop();
      trailingBlankCount += 1;
    }

    if (bodyLines.length === 0) {
      return header.chomp === "+" ? "\n".repeat(trailingBlankCount) : "";
    }

    let text;
    if (header.style === "|") {
      text = bodyLines.map((line) => line.text).join("\n");
    } else {
      const pieces = [];
      for (let i = 0; i < bodyLines.length; i += 1) {
        const current = bodyLines[i];
        if (i === 0) {
          pieces.push(current.text);
          continue;
        }
        const prev = bodyLines[i - 1];
        if (current.blank || prev.blank || current.text.startsWith(" ") || prev.text.startsWith(" ")) {
          pieces.push("\n", current.text);
        } else {
          pieces.push(" ", current.text);
        }
      }
      text = pieces.join("");
    }

    if (header.chomp === "-") return text;
    if (header.chomp === "+") return `${text}\n${"\n".repeat(trailingBlankCount)}`;
    return `${text}\n`;
  }

  function resolveMappingValue(parsed, ownerIndent) {
    if (parsed.blockScalarHeader) {
      return parseBlockScalar(parsed.blockScalarHeader, ownerIndent);
    }
    if (parsed.hasValue) {
      const next = peekNextContentLine();
      if (next && next.indent > ownerIndent) {
        throw syntaxError(
          fileLabel,
          next.lineNumber,
          `unexpected indentation after scalar value for key "${parsed.key}" (expected <= ${ownerIndent}, got ${next.indent})`,
        );
      }
      return parsed.inlineValue;
    }
    const next = peekNextContentLine();
    if (!next) return null;
    if (next.indent > ownerIndent) {
      index = next.cursor;
      return parseBlock(next.indent);
    }
    if (next.indent === ownerIndent && isSequenceItem(next.trimmed)) {
      index = next.cursor;
      return parseSequence(next.indent, { compact: true });
    }
    return null;
  }

  function parseMapping(mappingIndent, initialEntry = null) {
    const result = {};
    const seenKeys = new Set();

    if (initialEntry) {
      seenKeys.add(initialEntry.key);
      setOwnProperty(result, initialEntry.key, resolveMappingValue(initialEntry, mappingIndent));
    }

    while (true) {
      skipBlankAndComments();
      if (index >= lines.length) break;

      const raw = lines[index];
      const lineNumber = index + 1;
      const indent = countIndent(raw, fileLabel, lineNumber);

      if (indent < mappingIndent) break;
      if (indent > mappingIndent) {
        throw syntaxError(
          fileLabel,
          lineNumber,
          `unexpected indentation in mapping (expected ${mappingIndent}, got ${indent})`,
        );
      }

      const trimmed = raw.slice(indent);
      if (isSequenceItem(trimmed)) {
        throw syntaxError(
          fileLabel,
          lineNumber,
          `cannot mix sequence item into mapping at indent ${mappingIndent}`,
        );
      }

      const parsed = parseMappingLine(trimmed, fileLabel, lineNumber);
      if (!parsed) {
        throw syntaxError(fileLabel, lineNumber, `expected mapping entry ("key: value"), found: ${trimmed}`);
      }
      if (seenKeys.has(parsed.key)) {
        throw syntaxError(fileLabel, lineNumber, `duplicate mapping key "${parsed.key}"`);
      }
      seenKeys.add(parsed.key);
      index += 1;
      setOwnProperty(result, parsed.key, resolveMappingValue(parsed, mappingIndent));
    }

    return result;
  }

  function parseSequence(seqIndent, { compact = false } = {}) {
    const items = [];

    while (true) {
      skipBlankAndComments();
      if (index >= lines.length) break;

      const raw = lines[index];
      const lineNumber = index + 1;
      const indent = countIndent(raw, fileLabel, lineNumber);

      if (indent < seqIndent) break;
      if (indent > seqIndent) {
        throw syntaxError(
          fileLabel,
          lineNumber,
          `unexpected indentation in sequence (expected ${seqIndent}, got ${indent})`,
        );
      }

      const trimmed = raw.slice(indent);
      if (!isSequenceItem(trimmed)) {
        if (compact) break;
        throw syntaxError(
          fileLabel,
          lineNumber,
          `expected sequence item ("- ..."), found: ${trimmed}`,
        );
      }

      if (trimmed.startsWith("-\t")) {
        throw syntaxError(fileLabel, lineNumber, "tabs are not allowed after sequence indicator '-'");
      }

      const afterDash = raw.slice(indent + 1);
      const afterDashTrimmed = afterDash.trimStart();

      if (afterDashTrimmed.length === 0 || afterDashTrimmed.startsWith("#")) {
        index += 1;
        const next = peekNextContentLine();
        if (!next || next.indent <= seqIndent) {
          items.push(null);
        } else {
          index = next.cursor;
          items.push(parseBlock(next.indent));
        }
        continue;
      }

      const spacesAfterDash = afterDash.length - afterDashTrimmed.length;
      if (afterDash.slice(0, spacesAfterDash).includes("\t")) {
        throw syntaxError(fileLabel, lineNumber, "tabs are not allowed for indentation after '-'");
      }
      const contentIndent = indent + 1 + spacesAfterDash;

      const blockScalarHeader = parseBlockScalarHeader(afterDashTrimmed, fileLabel, lineNumber);
      if (blockScalarHeader) {
        index += 1;
        items.push(parseBlockScalar(blockScalarHeader, seqIndent));
        continue;
      }

      if (isSequenceItem(afterDashTrimmed)) {
        throw syntaxError(
          fileLabel,
          lineNumber,
          "nested inline sequence indicator ('- - ...') is not supported in workflow YAML",
        );
      }

      const inlineMapping = parseMappingLine(afterDashTrimmed, fileLabel, lineNumber);
      if (inlineMapping) {
        index += 1;
        items.push(parseMapping(contentIndent, inlineMapping));
        continue;
      }

      const scalarValue = parseInlineValue(afterDashTrimmed, fileLabel, lineNumber);
      index += 1;
      const next = peekNextContentLine();
      if (next && next.indent > seqIndent) {
        throw syntaxError(
          fileLabel,
          next.lineNumber,
          `unexpected indentation after sequence scalar (expected <= ${seqIndent}, got ${next.indent})`,
        );
      }
      items.push(scalarValue);
    }

    return items;
  }

  function parseBlock(expectedIndent) {
    const raw = lines[index];
    const lineNumber = index + 1;
    const indent = countIndent(raw, fileLabel, lineNumber);
    if (indent !== expectedIndent) {
      throw syntaxError(fileLabel, lineNumber, `unexpected indentation (expected ${expectedIndent}, got ${indent})`);
    }
    const trimmed = raw.slice(indent);
    if (isSequenceItem(trimmed)) {
      return parseSequence(indent);
    }
    return parseMapping(indent);
  }

  skipBlankAndComments();
  if (index >= lines.length) {
    throw syntaxError(fileLabel, 1, "YAML document is empty");
  }
  const rootIndent = countIndent(lines[index], fileLabel, index + 1);
  if (rootIndent !== 0) {
    throw syntaxError(fileLabel, index + 1, `unexpected root indentation (expected 0, got ${rootIndent})`);
  }

  const document = parseBlock(0);
  skipBlankAndComments();
  if (index < lines.length) {
    throw syntaxError(fileLabel, index + 1, `unexpected trailing content: ${lines[index].trim()}`);
  }
  return document;
}
