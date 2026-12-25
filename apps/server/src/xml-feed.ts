interface Tag { name: string; closing: boolean; selfClosing: boolean; start: number; end: number; raw: string }

/** One pass over markup; malformed openings never rescan the remaining document. */
function* tags(xml: string): Generator<Tag> {
  let cursor = 0;
  while (cursor < xml.length) {
    const start = xml.indexOf('<', cursor);
    if (start < 0) return;
    if (xml.startsWith('<![CDATA[', start) || xml.startsWith('<!--', start)) {
      const marker = xml.startsWith('<!--', start) ? '-->' : ']]>';
      const end = xml.indexOf(marker, start + (marker === '-->' ? 4 : 9));
      if (end < 0) throw new Error('订阅 XML 的注释或 CDATA 未完整结束');
      cursor = end + marker.length;
      continue;
    }
    let quote = '';
    let end = start + 1;
    for (; end < xml.length; end++) {
      const char = xml[end];
      if (quote) { if (char === quote) quote = ''; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === '>') break;
    }
    if (end === xml.length) throw new Error('订阅 XML 的标签未完整结束');
    const raw = xml.slice(start + 1, end);
    cursor = end + 1;
    const match = raw.match(/^\s*(\/?)\s*([A-Za-z_][\w:.-]*)/);
    if (match) yield { name: match[2].toLowerCase(), closing: Boolean(match[1]), selfClosing: /\/\s*$/.test(raw), start, end: cursor, raw };
  }
}

export function feedBlocks(xml: string): string[] {
  const blocks: string[] = [];
  let active: Tag | null = null;
  for (const tag of tags(xml)) {
    if (tag.name !== 'item' && tag.name !== 'entry') continue;
    if (!tag.closing && !tag.selfClosing) {
      if (active) throw new Error('订阅 XML 的条目嵌套或缺少结束标签');
      active = tag;
    } else if (tag.closing && active?.name === tag.name) {
      blocks.push(xml.slice(active.start, tag.end)); active = null;
    }
  }
  if (active) throw new Error('订阅 XML 的条目未完整结束');
  return blocks;
}

export function feedField(block: string, name: string): string {
  let start = -1;
  let depth = 0;
  for (const tag of tags(block)) {
    if (tag.name !== name.toLowerCase()) continue;
    if (!tag.closing && !tag.selfClosing) { if (!depth) start = tag.end; depth++; }
    else if (tag.closing && depth && --depth === 0) return block.slice(start, tag.start);
  }
  return '';
}

export function feedLink(block: string): string {
  for (const tag of tags(block)) if (tag.name === 'link' && !tag.closing) {
    const href = tag.raw.match(/(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const rel = tag.raw.match(/(?:^|\s)rel\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (href && (!rel || (rel[1] ?? rel[2]) === 'alternate')) return href[1] ?? href[2];
  }
  return '';
}
