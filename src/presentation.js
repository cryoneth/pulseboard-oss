const escapeXml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export function formatDuration(seconds = 0) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes.toLocaleString()}m`;
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  return remaining ? `${hours.toLocaleString()}h ${remaining}m` : `${hours.toLocaleString()}h`;
}

export function createChartSvg(series, metric, title) {
  const width = 1000;
  const height = 500;
  const margin = { top: 72, right: 42, bottom: 68, left: 78 };
  const chartWidth = width - margin.left - margin.right;
  const chartHeight = height - margin.top - margin.bottom;
  const values = series.map((day) =>
    metric === 'voice' ? Math.round(day.voiceSeconds / 60) : Number(day[metric] ?? 0),
  );
  const maximum = Math.max(1, ...values);
  const points = values.map((value, index) => {
    const x = margin.left + (index / Math.max(1, values.length - 1)) * chartWidth;
    const y = margin.top + chartHeight - (value / maximum) * chartHeight;
    return { x, y, value, date: series[index].date };
  });
  const line = points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${margin.left},${margin.top + chartHeight} ${line} ${margin.left + chartWidth},${margin.top + chartHeight}`;
  const grid = Array.from({ length: 5 }, (_, index) => {
    const ratio = index / 4;
    const y = margin.top + chartHeight * ratio;
    const label = Math.round(maximum * (1 - ratio));
    return `<line x1="${margin.left}" y1="${y}" x2="${margin.left + chartWidth}" y2="${y}" stroke="#334155"/><text x="${margin.left - 14}" y="${y + 5}" text-anchor="end" fill="#94a3b8" font-size="14">${label}</text>`;
  }).join('');
  const labels = points
    .filter((_, index) => index === 0 || index === points.length - 1 || index % Math.ceil(points.length / 6) === 0)
    .map(({ x, date }) => `<text x="${x}" y="${height - 28}" text-anchor="middle" fill="#94a3b8" font-size="14">${escapeXml(date.slice(5))}</text>`)
    .join('');
  const dots = points
    .map(({ x, y, value, date }) => `<circle cx="${x}" cy="${y}" r="5" fill="#a78bfa"><title>${escapeXml(date)}: ${value}</title></circle>`)
    .join('');
  const unit = metric === 'voice' ? 'minutes' : metric;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" rx="24" fill="#0f172a"/>
  <text x="${margin.left}" y="42" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="25" font-weight="700">${escapeXml(title)}</text>
  <text x="${width - margin.right}" y="42" text-anchor="end" fill="#94a3b8" font-family="system-ui,sans-serif" font-size="15">${escapeXml(unit)}</text>
  <g font-family="system-ui,sans-serif">${grid}${labels}</g>
  <polygon points="${area}" fill="#7c3aed" opacity="0.18"/>
  <polyline points="${line}" fill="none" stroke="#8b5cf6" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  ${dots}
</svg>`;
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function createDailyCsv(series) {
  const rows = [
    ['date', 'messages', 'voice_minutes', 'joins', 'leaves', 'member_count'],
    ...series.map((day) => [
      day.date,
      day.messages,
      Math.round(day.voiceSeconds / 60),
      day.joins,
      day.leaves,
      day.memberCount ?? '',
    ]),
  ];
  return rows.map((row) => row.map(csvCell).join(',')).join('\n');
}
