import { ResumeData } from '@/types';
import {
  captureResumeForExport,
  createExportContainer,
  renderResumeToContainer,
  waitForExportReady,
  cleanupExportContainer,
  getSafeFileName,
  ExportColors,
} from './exportUtils.tsx';

export interface PngExportOptions {
  templateId?: string;
  colors?: ExportColors;
  fileName?: string;
  onProgress?: (stage: string, progress: number) => void;
  /** Target DPI for output (default: 300 for print quality) */
  targetDpi?: number;
}

export async function exportResumeToPng(
  resumeData: ResumeData,
  options: PngExportOptions = {}
): Promise<Blob> {
  const { templateId = 'modern-1', colors } = options;

  if (!colors) {
    throw new Error('Colors are required for PNG export');
  }

  // Create export container and render resume
  const { container, contentDiv, root } = createExportContainer(colors);
  
  try {
    // PNG matches the builder's split preview, including the full page height.
    renderResumeToContainer(root, resumeData, templateId, colors, false);
    document.body.appendChild(container);

    // Wait for rendering to complete
    options.onProgress?.('Preparing resume...', 10);
    await waitForExportReady(contentDiv);

    // Capture at high resolution
    options.onProgress?.('Rendering high-resolution image...', 50);
    const { canvas } = await captureResumeForExport(contentDiv, colors);

    options.onProgress?.('Generating PNG...', 80);

    // Convert to blob
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => {
        resolve(blob);
      }, 'image/png', 1.0);
    });

    if (!blob) {
      throw new Error('Failed to create PNG blob');
    }

    options.onProgress?.('Complete', 100);
    return blob;
  } finally {
    cleanupExportContainer(container, root);
  }
}

/**
 * Convenience function to trigger PNG download.
 */
export async function downloadResumeAsPng(
  resumeData: ResumeData,
  title: string,
  options: PngExportOptions = {}
): Promise<void> {
  const blob = await exportResumeToPng(resumeData, {
    ...options,
    fileName: options.fileName || getSafeFileName(title, 'png'),
  });
  
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = options.fileName || getSafeFileName(title, 'png');
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
