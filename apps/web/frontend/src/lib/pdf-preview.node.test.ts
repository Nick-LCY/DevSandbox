// @vitest-environment node
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { expect, it } from 'vitest';

// 纯 ASCII，字符位置就是字节偏移。写入完整交叉引用表，避免解析器靠修复模式打开。
function singlePagePdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 320 480] >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f\r\n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n\r\n`;
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

it('真实 pdf.js legacy 解析单页 PDF 的页数和尺寸，浏览器 Worker 资产可解析', async () => {
  const worker = createRequire(import.meta.url).resolve('pdfjs-dist/build/pdf.worker.mjs');
  expect(existsSync(worker)).toBe(true);

  const task = getDocument({ data: singlePagePdf(), isEvalSupported: false, useWasm: false });
  try {
    const pdf = await task.promise;
    expect(pdf.numPages).toBe(1);
    const page = await pdf.getPage(1);
    expect(page.getViewport({ scale: 1 })).toMatchObject({ width: 320, height: 480 });
  } finally {
    await task.destroy();
  }
});
