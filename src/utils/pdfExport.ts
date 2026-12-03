import { jsPDF } from 'jspdf';
import { ResumeData } from '@/types';
import html2canvas from 'html2canvas';
import {
  createExportContainer,
  renderResumeToContainer,
  waitForExportReady,
  cleanupExportContainer,
  captureResumeForExport,
  getSafeFileName,
  A4_WIDTH_MM,
  A4_HEIGHT_MM,
  MARGIN_LEFT_MM,
  MARGIN_TOP_MM,
  CONTENT_WIDTH_MM,
  CONTENT_HEIGHT_MM,
  ExportColors,
  CAPTURE_SCALE,
  CONTENT_WIDTH_PX,
  CONTENT_HEIGHT_PX,
} from './exportUtils.tsx';

export interface PdfExportOptions {
  templateId?: string;
  colors?: ExportColors;
  fileName?: string;
  onProgress?: (stage: string, progress: number) => void;
}

/**
 * Prefer page cuts between resume blocks so a heading, card row, or job entry
 * is less likely to be split across two PDF pages.
 */
function getResumePageEnds(
  resumePreview: HTMLElement,
  contentHeightPx: number,
  pageHeightPx: number,
): number[] {
  const previewTop = resumePreview.getBoundingClientRect().top
  const breakCandidates = new Set<number>()
  const addBreakCandidate = (element: Element) => {
    const rect = element.getBoundingClientRect()
    const bottom = Math.round(rect.bottom - previewTop)
    if (bottom > 0 && bottom < contentHeightPx) breakCandidates.add(bottom)
  }

  const header = resumePreview.querySelector('header')
  if (header) addBreakCandidate(header)

  resumePreview.querySelectorAll('section[data-section]').forEach(section => {
    addBreakCandidate(section)

    const content = Array.from(section.children).find(child =>
      !/^H[1-3]$/.test(child.tagName)
    )
    if (!content || content.children.length < 2) return

    // Group cards that share a row (for example, the executive skills grid).
    const rowBottoms = new Map<number, number>()
    Array.from(content.children).forEach(child => {
      const rect = child.getBoundingClientRect()
      const rowTop = Math.round(rect.top - previewTop)
      rowBottoms.set(rowTop, Math.max(rowBottoms.get(rowTop) ?? 0, Math.round(rect.bottom - previewTop)))
    })
    rowBottoms.forEach(bottom => {
      if (bottom > 0 && bottom < contentHeightPx) breakCandidates.add(bottom)
    })
  })

  const sortedBreaks = Array.from(breakCandidates).sort((a, b) => a - b)
  const pageEnds: number[] = []
  let pageStart = 0

  while (pageStart < contentHeightPx) {
    const targetEnd = Math.min(pageStart + pageHeightPx, contentHeightPx)
    if (targetEnd >= contentHeightPx) {
      pageEnds.push(contentHeightPx)
      break
    }

    const minimumFilledEnd = pageStart + pageHeightPx * 0.45
    const safeEnd = sortedBreaks
      .filter(candidate => candidate >= minimumFilledEnd && candidate <= targetEnd - 4)
      .at(-1)
    const pageEnd = safeEnd ?? targetEnd

    if (pageEnd <= pageStart) break
    pageEnds.push(pageEnd)
    pageStart = pageEnd
  }

  return pageEnds
}

function createSearchableTextLines(pdf: jsPDF, resumePreview: HTMLElement): string[] {
  const printableText = resumePreview.innerText
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2022\u00b7]/g, '-')
    .replace(/\u00a0/g, ' ')
    .replace(/[^\x20-\x7E\n]/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  pdf.setFont('helvetica', 'normal')
  pdf.setFontSize(5)
  return pdf.splitTextToSize(printableText, CONTENT_WIDTH_MM - 2)
}

function addSearchableTextPage(
  pdf: jsPDF,
  lines: string[],
  pageIndex: number,
  pageCount: number,
  x: number,
  y: number,
): void {
  if (lines.length === 0) return

  const linesPerPage = Math.ceil(lines.length / pageCount)
  const pageLines = lines.slice(pageIndex * linesPerPage, (pageIndex + 1) * linesPerPage)
  if (pageLines.length > 0) {
    // Preserve the visual design while keeping the PDF selectable and ATS-readable.
    pdf.text(pageLines, x, y, { renderingMode: 'invisible', lineHeightFactor: 1.1 })
  }
}

export async function exportResumeToPdf(
  resumeData: ResumeData,
  options: PdfExportOptions = {}
): Promise<Blob> {
  const { templateId = 'modern-1', colors, fileName } = options;

  if (!colors) {
    throw new Error('Colors are required for PDF export');
  }

  console.log('[PDF EXPORT DEBUG] Starting export for template:', templateId);
  console.log('[PDF EXPORT DEBUG] Content width constants:', { CONTENT_WIDTH_MM, CONTENT_WIDTH_PX, CONTENT_HEIGHT_PX });

  // Create export container and render resume
  const { container, contentDiv, root } = createExportContainer(colors);
  
  console.log('[PDF EXPORT DEBUG] Container created:', { 
    containerWidth: container.style.width,
    contentDivWidth: contentDiv.style.width,
    contentDivMinHeight: contentDiv.style.minHeight
  });

  try {
    renderResumeToContainer(root, resumeData, templateId, colors);
    console.log('[PDF EXPORT DEBUG] Template rendered to container');
    
    document.body.appendChild(container);

    // Wait for rendering to complete
    options.onProgress?.('Preparing resume...', 10);
    await waitForExportReady(contentDiv);

    // INSPECT SOURCE DOM BEFORE CAPTURE
    const sourceResumePreview = contentDiv.querySelector('.resume-preview') as HTMLElement | null;
    if (sourceResumePreview) {
      const rect = sourceResumePreview.getBoundingClientRect();
      const computedStyle = window.getComputedStyle(sourceResumePreview);
      console.log('[PDF EXPORT DEBUG] SOURCE .resume-preview:', {
        width: rect.width,
        height: rect.height,
        display: computedStyle.display,
        gridTemplateColumns: computedStyle.gridTemplateColumns,
        widthStyle: sourceResumePreview.style.width
      });
      
      // Check main grid
      const mainGrid = sourceResumePreview.querySelector('[data-template="classic-executive"] > div.grid') as HTMLElement | null;
      if (mainGrid) {
        const gridRect = mainGrid.getBoundingClientRect();
        const gridStyle = window.getComputedStyle(mainGrid);
        console.log('[PDF EXPORT DEBUG] SOURCE main grid:', {
          width: gridRect.width,
          height: gridRect.height,
          display: gridStyle.display,
          gridTemplateColumns: gridStyle.gridTemplateColumns,
          className: mainGrid.className
        });
      }
      
      // Check sidebar
      const sidebar = sourceResumePreview.querySelector('aside') as HTMLElement | null;
      if (sidebar) {
        const sideRect = sidebar.getBoundingClientRect();
        const sideStyle = window.getComputedStyle(sidebar);
        console.log('[PDF EXPORT DEBUG] SOURCE sidebar:', {
          width: sideRect.width,
          height: sideRect.height,
          display: sideStyle.display,
          borderLeftWidth: sideStyle.borderLeftWidth,
          paddingLeft: sideStyle.paddingLeft,
          className: sidebar.className
        });
      } else {
        console.log('[PDF EXPORT DEBUG] SOURCE sidebar: NOT FOUND');
      }
      
      // Check experience date row
      const expRow = sourceResumePreview.querySelector('[data-section="experience"] .flex') as HTMLElement | null;
      if (expRow) {
        const rowStyle = window.getComputedStyle(expRow);
        console.log('[PDF EXPORT DEBUG] SOURCE experience row:', {
          display: rowStyle.display,
          flexDirection: rowStyle.flexDirection,
          justifyContent: rowStyle.justifyContent,
          className: expRow.className
        });
      }
    }

    // Capture the entire resume at high resolution once
    options.onProgress?.('Rendering high-resolution image...', 30);
    const { canvas, contentHeightPx, contentWidthPx } = await captureResumeForExport(contentDiv, colors);

    console.log('[PDF EXPORT DEBUG] Canvas captured:', { 
      canvasWidth: canvas.width, 
      canvasHeight: canvas.height,
      contentWidthPx,
      contentHeightPx
    });

    options.onProgress?.('Generating PDF...', 60);

    // Create PDF with A4 dimensions
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true,
    });

    // Calculate precise scaling: source canvas bitmap pixels -> mm
    // canvas.width = contentWidthPx * CAPTURE_SCALE (bitmap pixels)
    // Target: CONTENT_WIDTH_MM (printable area width in mm)
    const bitmapToMmScale = CONTENT_WIDTH_MM / canvas.width;
    const renderWidth = CONTENT_WIDTH_MM;
    const renderHeight = canvas.height * bitmapToMmScale;

    const pageWidth = pdf.internal.pageSize.getWidth();   // 210mm
    const pageHeight = pdf.internal.pageSize.getHeight(); // 297mm
    const marginX = MARGIN_LEFT_MM;
    const marginY = MARGIN_TOP_MM;
    const usableHeight = CONTENT_HEIGHT_MM; // 257mm

    const imgData = canvas.toDataURL('image/png', 1.0);
    const searchableTextLines = createSearchableTextLines(pdf, sourceResumePreview ?? contentDiv)

    // Keep the content aligned to the same top margin as the full-page preview.
    if (renderHeight <= usableHeight) {
      const x = marginX;
      const y = marginY;
      pdf.addImage(imgData, 'PNG', x, y, renderWidth, renderHeight);
      addSearchableTextPage(pdf, searchableTextLines, 0, 1, x, y + 3)
    } else {
      // Paginate at safe section/entry boundaries where possible.
      const pageHeightCss = usableHeight / bitmapToMmScale / CAPTURE_SCALE
      const pageEndsCss = sourceResumePreview
        ? getResumePageEnds(sourceResumePreview, contentHeightPx, pageHeightCss)
        : Array.from({ length: Math.ceil(canvas.height / (pageHeightCss * CAPTURE_SCALE)) }, (_, index) =>
            Math.min(contentHeightPx, (index + 1) * pageHeightCss)
          )
      if (pageEndsCss.at(-1) !== contentHeightPx) pageEndsCss.push(contentHeightPx)
      const pageEndsBitmap = pageEndsCss.map(end => Math.min(canvas.height, Math.round(end * CAPTURE_SCALE)))
      const totalPages = pageEndsBitmap.length
      let sourceY = 0

      for (let pageIndex = 0; pageIndex < totalPages; pageIndex++) {
        if (pageIndex > 0) {
          pdf.addPage();
        }

        // Source rectangle in canvas pixels (bitmap pixels)
        const sourceEnd = pageEndsBitmap[pageIndex]
        const sourceHeight = Math.min(sourceEnd - sourceY, canvas.height - sourceY)

        if (sourceHeight <= 0) continue;

        // Create slice canvas
        const sliceCanvas = document.createElement('canvas');
        sliceCanvas.width = canvas.width;
        sliceCanvas.height = sourceHeight;
        const sliceCtx = sliceCanvas.getContext('2d')!;
        sliceCtx.drawImage(
          canvas,
          0, sourceY, canvas.width, sourceHeight,
          0, 0, canvas.width, sourceHeight
        );

        const sliceImgData = sliceCanvas.toDataURL('image/png', 1.0);
        
        // Convert sourceHeight (bitmap pixels) to mm using same scale
        const sliceRenderHeight = sourceHeight * (CONTENT_WIDTH_MM / canvas.width);
        pdf.addImage(sliceImgData, 'PNG', marginX, marginY, renderWidth, sliceRenderHeight);
        addSearchableTextPage(pdf, searchableTextLines, pageIndex, totalPages, marginX, marginY + 3)
        sourceY = sourceEnd
        
        options.onProgress?.(`Writing page ${pageIndex + 1}/${totalPages}...`, 60 + (pageIndex / totalPages) * 35);
      }
    }

    options.onProgress?.('Finalizing PDF...', 95);

    return pdf.output('blob');
  } finally {
    cleanupExportContainer(container, root);
  }
}

/**
 * Convenience function to trigger PDF download.
 */
export async function downloadResumeAsPdf(
  resumeData: ResumeData,
  title: string,
  options: PdfExportOptions = {}
): Promise<void> {
  const blob = await exportResumeToPdf(resumeData, {
    ...options,
    fileName: options.fileName || getSafeFileName(title, 'pdf'),
  });
  
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = options.fileName || getSafeFileName(title, 'pdf');
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
