import type { PDFDocumentProxy } from 'pdfjs-dist';

/** A field of a PDF form, placed in percent of the page as it is shown. */
export interface FormField {
  id: string;
  kind: 'text' | 'check' | 'radio' | 'choice';
  label: string;
  value: string | boolean;
  /** Fields of one group, such as the radio buttons of a question. */
  group: string;
  multiline: boolean;
  password: boolean;
  longest?: number;
  options: { value: string; label: string }[];
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Widget {
  id: string;
  subtype: string;
  fieldType?: string;
  fieldName?: string;
  fieldValue?: unknown;
  alternativeText?: string;
  readOnly?: boolean;
  hidden?: boolean;
  multiLine?: boolean;
  password?: boolean;
  maxLen?: number;
  checkBox?: boolean;
  radioButton?: boolean;
  pushButton?: boolean;
  exportValue?: string;
  buttonValue?: string;
  options?: { exportValue: string; displayValue: string }[];
  rect: [number, number, number, number];
}

export async function formFields(document: PDFDocumentProxy, index: number): Promise<FormField[]> {
  const page = await document.getPage(index + 1);
  const viewport = page.getViewport({ scale: 1 });
  const widgets = (await page.getAnnotations({ intent: 'display' })) as Widget[];
  return widgets.flatMap((widget) => {
    if (widget.subtype !== 'Widget' || widget.readOnly || widget.hidden || widget.pushButton || widget.fieldType === 'Sig') return [];
    const kind = widget.checkBox ? 'check' : widget.radioButton ? 'radio' : widget.fieldType === 'Ch' ? 'choice' : widget.fieldType === 'Tx' ? 'text' : undefined;
    if (!kind) return [];
    const [x1, y1] = viewport.convertToViewportPoint(widget.rect[0], widget.rect[1]) as [number, number];
    const [x2, y2] = viewport.convertToViewportPoint(widget.rect[2], widget.rect[3]) as [number, number];
    const stored = document.annotationStorage.getRawValue(widget.id) as { value?: unknown } | undefined;
    const now = stored?.value ?? widget.fieldValue;
    const on = kind === 'check' ? widget.exportValue : widget.buttonValue;
    const value = kind === 'check' || kind === 'radio' ? (typeof now === 'boolean' ? now : now === on) : String((Array.isArray(now) ? now[0] : now) ?? '');
    return [{
      id: widget.id,
      kind,
      label: widget.alternativeText || widget.fieldName || '',
      value,
      group: widget.fieldName ?? widget.id,
      multiline: !!widget.multiLine,
      password: !!widget.password,
      longest: widget.maxLen || undefined,
      options: (widget.options ?? []).map(({ exportValue, displayValue }) => ({ value: exportValue, label: displayValue })),
      left: (Math.min(x1, x2) / viewport.width) * 100,
      top: (Math.min(y1, y2) / viewport.height) * 100,
      width: (Math.abs(x2 - x1) / viewport.width) * 100,
      height: (Math.abs(y2 - y1) / viewport.height) * 100,
    }];
  });
}

/** A drawn signature, in the pixels it was drawn with. */
export interface Ink {
  path: string;
  width: number;
  height: number;
  thickness: number;
  color: string;
}
