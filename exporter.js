function escapeCsvCell(value) {
  let str = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatMessageRecord(msg) {
  const safeMsg = msg && typeof msg === 'object' ? msg : {};
  const author = safeMsg.author && typeof safeMsg.author === 'object' ? safeMsg.author : {};
  const authorName = author.global_name || author.username || 'Unknown';
  const username = author.username || 'unknown';
  const attachments = Array.isArray(safeMsg.attachments)
    ? safeMsg.attachments.map((a) => (a && typeof a === 'object' ? a.url : null)).filter(Boolean)
    : [];
  return {
    id: safeMsg.id || '',
    timestamp: safeMsg.timestamp || '',
    author_id: author.id || '',
    author_name: authorName,
    username,
    content: safeMsg.content || '',
    attachments,
    pinned: Boolean(safeMsg.pinned)
  };
}

function buildExportContent(messages, format, meta = {}) {
  const ordered = [...(Array.isArray(messages) ? messages : [])].reverse().map(formatMessageRecord);

  if (format === 'json') {
    const payload = {
      exported_at: new Date().toISOString(),
      source: meta.label || 'Discord Channel',
      channel_id: meta.channelId || '',
      message_count: ordered.length,
      messages: ordered
    };
    return {
      content: JSON.stringify(payload, null, 2),
      mime: 'application/json;charset=utf-8',
      ext: 'json'
    };
  }

  if (format === 'csv') {
    const header = ['ID', 'Timestamp', 'Author ID', 'Author Name', 'Username', 'Content', 'Attachments', 'Pinned'];
    const lines = [header.join(',')];
    for (const m of ordered) {
      lines.push(
        [
          escapeCsvCell(m.id),
          escapeCsvCell(m.timestamp),
          escapeCsvCell(m.author_id),
          escapeCsvCell(m.author_name),
          escapeCsvCell(m.username),
          escapeCsvCell(m.content),
          escapeCsvCell(m.attachments.join(' | ')),
          escapeCsvCell(m.pinned ? 'true' : 'false')
        ].join(',')
      );
    }
    return {
      content: '\uFEFF' + lines.join('\r\n'),
      mime: 'text/csv;charset=utf-8',
      ext: 'csv'
    };
  }

  const lines = [
    `# Export: ${meta.label || 'Discord Channel'}`,
    `# Channel ID: ${meta.channelId || 'unknown'}`,
    `# Exported: ${new Date().toISOString()}`,
    `# Messages: ${ordered.length}`,
    ''
  ];
  for (const m of ordered) {
    const ts = m.timestamp ? m.timestamp.replace('T', ' ').slice(0, 19) : '';
    lines.push(`[${ts}] ${m.author_name} (@${m.username}): ${m.content}`);
    if (m.attachments.length > 0) {
      lines.push(`  Attachments: ${m.attachments.join(', ')}`);
    }
  }
  return {
    content: lines.join('\n'),
    mime: 'text/plain;charset=utf-8',
    ext: 'txt'
  };
}

function sanitizeFilename(name) {
  return (
    String(name || 'export')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'export'
  );
}

function triggerLocalDownload(content, mime, filename) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    escapeCsvCell,
    formatMessageRecord,
    buildExportContent,
    sanitizeFilename,
    triggerLocalDownload
  };
}
