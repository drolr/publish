import {
  observeCoverClick,
  type CoverClickObservation,
} from './cover-click-observation';
import { defaultUploadWaits, type UploadWaits } from './upload-waits';
import { coverResourceKey as resource } from './cover-resource';
import { createHash } from 'node:crypto';
import type { Page, ElementHandle, JSHandle, Locator } from 'playwright-core';
import { CoverUploadInputSchema } from '../../../contracts/cover-upload';
import type {
  CoverPageDriver,
  CoverPageObservation,
  CoverUploadFile,
  CoverUploadTerminal,
} from './cover-pages';
import type { EditorEvidence } from './content-evidence';
import { sameOperationEditor } from './content-evidence';
import { assertSafe, fail, exceptionCategory } from './production-state';
import {
  captureUploadSelection,
  type SelectionCapture,
} from './production-upload-selection';

// Candidate semantics, NOT live G1 acceptance. Triple associations and failed /
// partial terminal states are deliberately unimplemented. The public adapter
// implements SINGLE only. UI and live admission remain independent gates.
export const productionCoverUploadSupported = true;
const layerSelector =
  '[role="dialog"],[aria-modal="true"],.ant-modal,.arco-modal,.arco-modal-wrapper,.ant-modal-wrap,.arco-modal-mask,.ant-modal-mask';
const modalSelector = '[role="dialog"],[aria-modal="true"],.ant-modal';
const bodySelector = 'div[contenteditable="true"]:not([role])';
type NodeHandle = ElementHandle<Element>;
export type OwnedCoverModalProof = Readonly<{
  page: Page;
  generation: string;
  epoch: number;
  modal: NodeHandle;
  wrapper: NodeHandle;
  mask: NodeHandle;
  selectedFileVerified?: boolean;
}>;
export type CoverStage =
  | 'after-selection'
  | 'after-upload-review'
  | 'after-library-review'
  | 'before-confirm'
  | 'after-cover-review';
/** Internal pause-only instrumentation: no result/proof can be supplied. */
export type CoverEffect =
  'mode' | 'open' | 'upload' | 'uncheck' | 'confirm' | 'cancel';
export type CoverStageGate = {
  reserve(effect: CoverEffect): Promise<void>;
  pause(
    stage: CoverStage,
    observation: Readonly<CoverPageObservation>,
    readCurrent?: () => Promise<Readonly<CoverPageObservation>>,
  ): Promise<void>;
};
/** Fixed internal boundaries only; never include page content or exception text. */
export type CoverOpenPhase =
  | 'guard'
  | 'read-editor'
  | 'capture-nodes'
  | 'capture-region'
  | 'switch-mode'
  | 'prepare-slot'
  | 'slot-click'
  | 'modal-visible'
  | 'modal-structure'
  | 'modal-handles'
  | 'inspect';
export type CoverOpenDiagnostic = Readonly<{
  phase: CoverOpenPhase;
  status: 'start' | 'returned' | 'failed';
  elapsedMs: number;
  exceptionCategory?: ReturnType<typeof exceptionCategory>;
  clickBlocker?:
    | 'footer'
    | 'pointer-intercepted'
    | 'unstable'
    | 'not-visible'
    | 'disabled'
    | 'unknown';
}>;
function clickBlocker(error: unknown): CoverOpenDiagnostic['clickBlocker'] {
  if (!(error instanceof Error)) return 'unknown';
  // Keep only the last recognized actionability result. The call log itself
  // may contain page text and must never be written to the diagnostic file.
  for (const line of error.message.split('\n').reverse()) {
    if (line.includes('intercepts pointer events'))
      return line.includes('footer-tip') ? 'footer' : 'pointer-intercepted';
    if (line.includes('element is not stable')) return 'unstable';
    if (
      line.includes('element is not visible') ||
      line.includes('outside of the viewport')
    )
      return 'not-visible';
    if (line.includes('element is not enabled')) return 'disabled';
  }
  return 'unknown';
}
/** Bounded terminal evidence only; never filenames, resource URLs or digests. */
export type CoverTerminalDiagnostic = Readonly<{
  stage: 'prerequisites' | 'selection' | 'dom' | 'association';
  prerequisites: boolean;
  state?: 'uploading' | 'complete' | 'rejected' | 'unknown';
  selectedFileRetained?: boolean;
  inputConnected?: boolean;
  inputNodeStable?: boolean;
  nodeCount?: number;
  busy?: boolean;
  completionMarkerCount?: number;
  previewCount?: number;
  previewLoaded?: boolean;
  previewResourceValid?: boolean;
  previewSourceKind?:
    | 'missing'
    | 'invalid'
    | 'https'
    | 'https-fragment'
    | 'https-credentials'
    | 'blob'
    | 'data'
    | 'http'
    | 'other';
  previewNodeStable?: boolean;
  associationStable?: boolean;
}>;
export type ProductionCoverContext = {
  waits?: UploadWaits;
  clickDiagnostic?(event: CoverClickObservation): void;
  openDiagnostic?(event: CoverOpenDiagnostic): void;
  terminalDiagnostic?(event: CoverTerminalDiagnostic): void;
  stages?: CoverStageGate;
  currentPage(): Page;
  generation(): string | null;
  guard(proof?: OwnedCoverModalProof): Promise<void>;
  readEditor(proof?: OwnedCoverModalProof): Promise<EditorEvidence>;
  invalidateInspection(): void;
};
function sameCoverObservation(
  before: CoverPageObservation,
  after: CoverPageObservation,
): boolean {
  return (
    before.generation === after.generation &&
    sameOperationEditor(before.editor, after.editor) &&
    before.modal === after.modal &&
    before.settlement === after.settlement &&
    before.mode === after.mode &&
    before.result === after.result &&
    before.libraryChecked === after.libraryChecked &&
    JSON.stringify(before.items) === JSON.stringify(after.items)
  );
}
async function handle(locator: Locator): Promise<NodeHandle> {
  if ((await locator.count()) !== 1)
    return fail('PAGE_CHANGED', 'cover-node-not-unique');
  const node = await locator.elementHandle();
  if (!node) return fail('PAGE_CHANGED');
  return node;
}
async function same(node: NodeHandle, locator: Locator) {
  if (
    (await locator.count()) !== 1 ||
    !(await node.evaluate(
      (old, current) => old.isConnected && old === current,
      await locator.elementHandle(),
    ))
  )
    fail('PAGE_CHANGED', 'cover-node-replaced');
}
async function coverClickPosition(slot: NodeHandle) {
  return slot.evaluate((node) => {
    const doc = node.ownerDocument;
    const centerHit = (rect: DOMRect) =>
      doc.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
    let rect = node.getBoundingClientRect();
    if (
      rect.top < 0 ||
      rect.bottom > innerHeight ||
      centerHit(rect)?.closest('.footer-tip')
    ) {
      node.scrollIntoView({
        block: 'center',
        inline: 'nearest',
        behavior: 'instant',
      });
      rect = node.getBoundingClientRect();
    }
    const footer = centerHit(rect)?.closest('.footer-tip');
    if (!footer) return undefined;
    // At the bottom of the scroll range, only the top of the empty slot
    // may be exposed. Use a point on that same retained element.
    const x = rect.left + rect.width / 2;
    const top = Math.max(0, rect.top + node.clientTop);
    const bottom = Math.min(
      innerHeight,
      footer.getBoundingClientRect().top,
      rect.bottom,
    );
    const y = (top + bottom) / 2;
    if (bottom <= top || !node.contains(doc.elementFromPoint(x, y)))
      return undefined;
    return {
      x: x - rect.left - node.clientLeft,
      y: y - rect.top - node.clientTop,
    };
  });
}
/** Rechecked by BOTH driver and context entry. A boolean cannot own an overlay.
 * No raw page content or resource URL is returned to diagnostics. */
export async function assertOwnedCoverModal(
  page: Page,
  generation: string | null,
  proof: OwnedCoverModalProof,
) {
  if (proof.page !== page || !generation || proof.generation !== generation)
    fail('PAGE_CHANGED', 'cover-generation');
  const valid = await page.evaluate(
    ({ modal, wrapper, mask, epoch, selector }) => {
      if (
        performance.timeOrigin !== epoch ||
        ![modal, wrapper, mask].every((n) => n.isConnected)
      )
        return false;
      if (
        !wrapper.matches('.arco-modal-wrapper,.ant-modal-wrap') ||
        modal.closest('.arco-modal-wrapper,.ant-modal-wrap') !== wrapper ||
        !mask.matches('.arco-modal-mask,.ant-modal-mask') ||
        mask.parentElement !== wrapper.parentElement ||
        mask.childNodes.length !== 0
      )
        return false;
      const layers = Array.from(document.querySelectorAll(selector));
      if (layers.length > 24) return false;
      const shown = layers.filter(
        (e) =>
          e.getClientRects().length &&
          getComputedStyle(e).visibility === 'visible',
      );
      if (
        shown.length !== 3 ||
        !shown.includes(modal) ||
        !shown.includes(wrapper) ||
        !shown.includes(mask)
      )
        return false;
      if (modal.querySelectorAll('*').length > 120) return false;
      // Reject a foreign fixed layer even when it uses no known modal class.
      for (const [x, y] of [
        [0.5, 0.5],
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
      ]) {
        let node = document.elementFromPoint(innerWidth * x!, innerHeight * y!);
        for (
          let depth = 0;
          node && depth < 8 && !['BODY', 'HTML'].includes(node.tagName);
          depth++, node = node.parentElement
        ) {
          const style = getComputedStyle(node),
            rect = node.getBoundingClientRect();
          if (
            style.position === 'fixed' &&
            style.pointerEvents !== 'none' &&
            style.visibility === 'visible' &&
            rect.width > innerWidth * 0.7 &&
            rect.height > innerHeight * 0.7 &&
            node !== wrapper &&
            node !== mask &&
            node !== modal &&
            !modal.contains(node)
          )
            return false;
        }
      }
      return true;
    },
    { ...proof, page: undefined, selector: layerSelector },
  );
  if (!valid) fail('PAGE_CHANGED', 'cover-owned-layers');
  // Existing login/security/permission checks remain active as well.
  await assertSafe(
    page,
    true,
    proof.selectedFileVerified ? proof.modal : undefined,
  );
}
async function region(page: Page) {
  const label = page.getByText('展示封面', { exact: true });
  if ((await label.count()) !== 1 || !(await label.isVisible()))
    return fail('PAGE_CHANGED', 'cover-region');
  let r = label;
  for (let depth = 0; depth < 6; depth++) {
    r = r.locator('..');
    if (
      !(await r.evaluate(
        (e) =>
          !['BODY', 'HTML', 'MAIN', 'HEADER'].includes(e.tagName) &&
          e.querySelectorAll('*').length <= 120 &&
          !e.querySelector('textarea,[contenteditable]'),
      ))
    )
      break;
    if (await r.getByText(/^(插入超级店铺|发文设置|车系选择|存草稿)$/).count())
      break;
    const s = r.getByText('单图', { exact: true }),
      t = r.getByText('三图', { exact: true });
    if ((await s.count()) !== 1 || (await t.count()) !== 1) continue;
    const sl = s.locator('xpath=ancestor::label[1]'),
      tl = t.locator('xpath=ancestor::label[1]');
    for (const l of [sl, tl]) {
      if (
        (await l.count()) !== 1 ||
        !(await l.isVisible()) ||
        !(await l.evaluate(
          (e) =>
            e instanceof HTMLLabelElement &&
            e.querySelectorAll('input[type=radio]').length === 1 &&
            e.control === e.querySelector('input[type=radio]') &&
            !e.closest(
              'a,button,[role=button],[role=link],[role=menuitem],[role=tab]',
            ),
        ))
      )
        return fail('PAGE_CHANGED', 'cover-radio-association');
    }
    const si = sl.locator('input[type=radio]'),
      ti = tl.locator('input[type=radio]');
    if (
      (await si.evaluate(
        (e, other) => e === other,
        await ti.elementHandle(),
      )) ||
      (await si.isDisabled()) ||
      (await ti.isDisabled()) ||
      (await si.isChecked()) === (await ti.isChecked())
    )
      return fail('PAGE_CHANGED', 'cover-radio-state');
    const slots = r.locator('.article-cover-images:visible');
    if ((await slots.count()) !== 1) return fail('PAGE_CHANGED', 'cover-slots');
    return {
      r,
      sl,
      tl,
      si,
      ti,
      slots,
      mode: (await si.isChecked()) ? ('single' as const) : ('triple' as const),
    };
  }
  return fail('PAGE_CHANGED', 'cover-region-unbounded');
}
async function empty(slots: Locator) {
  return slots.evaluate((e) => {
    if (
      e.closest(
        'a,button,[role=button],[role=link],[role=menuitem],[role=tab],[contenteditable]',
      ) ||
      e.tagName !== 'DIV' ||
      e.childNodes.length !== 1
    )
      return false;
    const add = e.firstElementChild;
    if (
      !add ||
      add.tagName !== 'DIV' ||
      !add.classList.contains('article-cover-add') ||
      add.childNodes.length !== 1 ||
      add.matches('[role],a,button')
    )
      return false;
    const icon = add.firstElementChild;
    return (
      !!icon &&
      icon.tagName === 'IMG' &&
      icon.classList.contains('plus-icon') &&
      !icon.matches('[role],a,button') &&
      icon.childNodes.length === 0
    );
  });
}
/** Readback uses the observed SINGLE source-object forms, with exact URL
 * fallback for unknown shapes. Existing non-cover tasks ignore this projection. */
export async function hasEmptyProductionCover(page: Page): Promise<boolean> {
  const slots = page.locator('.article-cover-images:visible');
  return (await slots.count()) === 1 && (await empty(slots));
}
export async function readProductionLocalCover(
  page: Page,
  waitForImage = false,
): Promise<NonNullable<EditorEvidence['localCover']>> {
  const unknown = {
    known: false,
    mode: null,
    items: [],
    pendingUploads: true,
  } as const;
  try {
    if (await page.locator(modalSelector + ':visible').count())
      return { ...unknown, items: [] };
    const r = await region(page);
    if (await empty(r.slots))
      return { known: true, mode: 'none', items: [], pendingUploads: false };
    const observed = await r.slots.evaluate(async (e, wait) => {
      if (
        e.querySelector('[role=progressbar],[aria-busy=true],progress') ||
        e.querySelectorAll('*').length > 30
      )
        return null;
      const imgs = Array.from(e.querySelectorAll('img')).filter(
        (i) => !i.classList.contains('plus-icon'),
      );
      if (imgs.length !== 1) return null;
      const i = imgs[0]!;
      const source = i.src;
      const sourceSet = i.srcset;
      if (wait && !i.complete) {
        // Wait only for this already present image; never select/upload again.
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            observer.disconnect();
            i.removeEventListener('load', finish);
            i.removeEventListener('error', finish);
            resolve();
          };
          const observer = new MutationObserver(() => {
            if (
              !e.isConnected ||
              !i.isConnected ||
              i.src !== source ||
              i.srcset !== sourceSet
            )
              finish();
          });
          const timer = setTimeout(finish, 10000);
          observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['src', 'srcset'],
          });
          i.addEventListener('load', finish);
          i.addEventListener('error', finish);
          if (i.complete) finish();
        });
      }
      if (
        !e.isConnected ||
        !i.isConnected ||
        i.src !== source ||
        i.srcset !== sourceSet ||
        e.querySelectorAll('img:not(.plus-icon)').length !== 1 ||
        e.querySelector('img:not(.plus-icon)') !== i
      )
        return null;
      if (
        !i.getClientRects().length ||
        !i.complete ||
        i.naturalWidth <= 0 ||
        i.naturalHeight <= 0
      )
        return null;
      try {
        const u = new URL(i.currentSrc);
        if (u.protocol !== 'https:' || u.username || u.password || u.hash)
          return null;
      } catch {
        return null;
      }
      return i.currentSrc;
    }, waitForImage);
    if (r.mode !== 'single' || !observed) return { ...unknown, items: [] };
    return {
      known: true,
      mode: 'single',
      items: [{ position: 0, resourceKey: resource(observed), loaded: true }],
      pendingUploads: false,
    };
  } catch {
    return { ...unknown, items: [] };
  }
}
export function createProductionCoverDriver(
  context: ProductionCoverContext,
): CoverPageDriver {
  const waits = context.waits ?? defaultUploadWaits;
  let proof: OwnedCoverModalProof | undefined,
    input: NodeHandle | undefined,
    fileObjects: JSHandle<readonly File[]> | undefined,
    selectionCapture: JSHandle<SelectionCapture> | undefined;
  let editorBinding: EditorEvidence | undefined,
    generation: string | null = null,
    epoch: number | undefined;
  let titleNode: NodeHandle | undefined,
    bodyNode: NodeHandle | undefined,
    slotsNode: NodeHandle | undefined;
  let mode: 'single' | 'triple' | undefined,
    files: CoverUploadFile[] | undefined;
  let opened = false,
    uploadAttempted = false,
    confirmAttempted = false,
    cancelAttempted = false,
    uncheckAttempted = false;
  let closed: 'confirmed' | 'cancelled' | undefined,
    items: CoverPageObservation['items'] = [];
  let libraryNode: NodeHandle | undefined;
  let previewNode: NodeHandle | undefined;
  let associationInvalid = false;
  let terminalCheck = 'cover-terminal-unverified';
  let terminalState: CoverTerminalDiagnostic['state'] = 'unknown';
  let terminalHasPreview = false;
  async function disposeSelection() {
    const capture = selectionCapture,
      objects = fileObjects,
      node = closed ? input : undefined;
    selectionCapture = undefined;
    fileObjects = undefined;
    if (closed) input = undefined;
    if (capture) {
      try {
        await capture.evaluate((value) => value.dispose());
      } catch {
        /* A destroyed document already removed its listeners. */
      }
    }
    await Promise.allSettled([
      capture?.dispose(),
      objects?.dispose(),
      node?.dispose(),
    ]);
  }

  async function guard() {
    if (associationInvalid) fail('PAGE_CHANGED', 'cover-association-drift');
    const p = context.currentPage();
    if (
      generation &&
      (context.generation() !== generation ||
        (await p.evaluate(() => performance.timeOrigin)) !== epoch)
    )
      fail('PAGE_CHANGED', 'cover-document');
    if (proof) await assertOwnedCoverModal(p, context.generation(), proof);
    await context.guard(proof);
    if (editorBinding) {
      const e = await context.readEditor(proof);
      if (e.pendingUploads || e.operation?.saving)
        fail('PAGE_CHANGED', 'cover-independent-operation-pending');
      if (!sameOperationEditor(editorBinding, e))
        fail('PAGE_CHANGED', 'cover-editor-drift');
      await same(titleNode!, p.locator('textarea:visible'));
      await same(bodyNode!, p.locator(bodySelector + ':visible'));
      const r = await region(p);
      await same(slotsNode!, r.slots);
      if (r.mode !== mode) fail('PAGE_CHANGED', 'cover-mode-drift');
    }
  }
  async function library() {
    if (!proof) return null;
    const modal = context
      .currentPage()
      .locator(modalSelector)
      .filter({
        has: context.currentPage().getByText('上传图片', { exact: true }),
      });
    const boxes = modal.getByRole('checkbox', {
      name: '保存到素材库',
      exact: true,
    });
    if ((await boxes.count()) !== 1) return null;
    const box = boxes;
    const valid = await box.evaluate(
      (e) =>
        e instanceof HTMLInputElement &&
        e.type === 'checkbox' &&
        !e.disabled &&
        !e.indeterminate &&
        e.labels?.length === 1 &&
        e.labels[0]!.control === e &&
        e.labels[0]!.textContent?.trim() === '保存到素材库',
    );
    if (!valid) return null;
    if (libraryNode) await same(libraryNode, box);
    else libraryNode = await handle(box);
    return box.isChecked();
  }
  async function terminal() {
    const observation: {
      -readonly [
        K in keyof CoverTerminalDiagnostic
      ]: CoverTerminalDiagnostic[K];
    } = {
      stage: 'prerequisites',
      prerequisites:
        !!proof && !!files && !!input && !!fileObjects && mode === 'single',
    };
    terminalState = 'unknown';
    terminalHasPreview = false;
    try {
      terminalCheck = 'cover-terminal-prerequisites';
      if (!proof || !files || !input || !fileObjects || mode !== 'single')
        return null;
      const p = context.currentPage();
      const captureValid =
        selectionCapture &&
        (await selectionCapture.evaluate(
          (capture) =>
            !capture.invalid &&
            capture.inputCount === 1 &&
            capture.changeCount === 1,
        ));
      const currentInput = p.locator(modalSelector).locator('input[type=file]');
      const connected = await input.evaluate((e) => e.isConnected);
      observation.stage = 'selection';
      observation.inputConnected = connected;
      if (connected) {
        observation.inputNodeStable = false;
        await same(input, currentInput);
        observation.inputNodeStable = true;
      } else if ((await currentInput.count()) !== 0)
        fail('PAGE_CHANGED', 'cover-input-replaced');
      const retained =
        !!captureValid &&
        (connected
          ? await input.evaluate(
              (e, original) =>
                e instanceof HTMLInputElement &&
                !e.disabled &&
                (e.files?.length === 0 ||
                  (e.files?.length === original.length &&
                    original.every((f, i) => e.files![i] === f))),
              fileObjects,
            )
          : true);
      observation.selectedFileRetained = retained;
      if (!retained) {
        terminalCheck = 'cover-selected-file-not-retained';
        if (previewNode) associationInvalid = true;
        return null;
      }
      const data = await proof.modal.evaluate((e) => {
        const nodeCount = e.querySelectorAll('*').length;
        if (nodeCount > 120) return { nodeCount, resource: null };
        const busy = Array.from(
          e.querySelectorAll('[role=progressbar],[aria-busy=true],progress'),
        ).some(
          (n) =>
            n.getClientRects().length &&
            getComputedStyle(n).visibility === 'visible',
        );
        const labels = Array.from(e.querySelectorAll('*')).filter(
          (n) =>
            n.childElementCount === 0 &&
            n.textContent?.trim() === '上传完成，可以拖拽调整图片顺序' &&
            n.getClientRects().length &&
            getComputedStyle(n).visibility === 'visible',
        );
        const rejected = Array.from(
          e.querySelectorAll(
            '[role=alert],[aria-invalid=true],.ant-form-item-explain-error,.ant-upload-list-item-error',
          ),
        ).some(
          (n) =>
            n.getClientRects().length &&
            getComputedStyle(n).visibility === 'visible',
        );
        const imgs = Array.from(e.querySelectorAll('img')).filter(
          (n) =>
            n.getClientRects().length &&
            getComputedStyle(n).visibility === 'visible',
        );
        const i = imgs.length === 1 ? imgs[0] : undefined;
        const previewLoaded =
          !!i && i.complete && i.naturalWidth > 0 && i.naturalHeight > 0;
        let previewResourceValid = false;
        let previewSourceInvalid = false;
        try {
          const u = new URL(i?.currentSrc ?? '');
          previewResourceValid =
            u.protocol === 'https:' && !u.username && !u.password && !u.hash;
        } catch {
          // Invalid resource identity is unknown, with no URL in diagnostics.
        }
        let previewSourceKind: CoverTerminalDiagnostic['previewSourceKind'] =
          'missing';
        if (i) {
          try {
            const source = new URL(i.currentSrc || i.src);
            switch (source.protocol) {
              case 'https:':
                previewSourceKind =
                  source.username || source.password
                    ? 'https-credentials'
                    : source.hash
                      ? 'https-fragment'
                      : 'https';
                break;
              case 'http:':
                previewSourceKind = 'http';
                break;
              case 'blob:':
                previewSourceKind = 'blob';
                break;
              case 'data:':
                previewSourceKind = 'data';
                break;
              default:
                previewSourceKind = 'other';
            }
            // The platform can show a local object URL before the uploaded
            // image gets its HTTPS URL. Only the latter can pin a resource.
            const temporaryPreview =
              source.protocol === 'blob:' && source.origin === location.origin;
            previewSourceInvalid =
              (source.protocol !== 'https:' && !temporaryPreview) ||
              !!source.username ||
              !!source.password ||
              !!source.hash;
          } catch {
            previewSourceInvalid = true;
            if (i.currentSrc || i.src) previewSourceKind = 'invalid';
          }
        }
        return {
          nodeCount,
          busy,
          rejected,
          completionMarkerCount: labels.length,
          previewCount: imgs.length,
          previewLoaded,
          previewResourceValid,
          previewSourceKind,
          previewSourceInvalid,
          resource:
            !busy &&
            !rejected &&
            labels.length === 1 &&
            previewLoaded &&
            previewResourceValid
              ? i!.currentSrc
              : null,
        };
      });
      const {
        resource: terminalResource,
        rejected,
        previewSourceInvalid,
        ...domObservation
      } = data;
      terminalState = rejected
        ? 'rejected'
        : data.busy
          ? 'uploading'
          : 'unknown';
      terminalHasPreview = (data.previewCount ?? 0) > 0;
      Object.assign(observation, { stage: 'dom', ...domObservation });
      if (!terminalResource) {
        terminalCheck =
          data.completionMarkerCount === 1 && previewSourceInvalid
            ? 'cover-terminal-resource-invalid'
            : 'cover-terminal-dom-unverified';
        if (previewNode) associationInvalid = true;
        return null;
      }
      const observed: CoverPageObservation['items'] = [
        {
          position: 0,
          assetKey: files[0]!.assetKey,
          sha256: files[0]!.sha256,
          resourceKey: resource(terminalResource),
          loaded: true,
        },
      ];
      try {
        observation.stage = 'association';
        const preview = p.locator(modalSelector).locator('img:visible');
        if (previewNode) {
          observation.previewNodeStable = false;
          await same(previewNode, preview);
          observation.previewNodeStable = true;
          observation.associationStable =
            JSON.stringify(observed) === JSON.stringify(items);
          if (JSON.stringify(observed) !== JSON.stringify(items))
            fail('PAGE_CHANGED', 'cover-association-drift');
        } else {
          // Pin the FIRST complete causal association, before any review pause.
          // A later observation must never assign a new remote resource to this File.
          const node = await handle(preview);
          if (
            !(await node.evaluate(
              (image, url) =>
                image instanceof HTMLImageElement &&
                image.isConnected &&
                image.complete &&
                image.naturalWidth > 0 &&
                image.naturalHeight > 0 &&
                image.currentSrc === url,
              terminalResource,
            ))
          )
            fail('PAGE_CHANGED', 'cover-association-drift');
          previewNode = node;
          items = structuredClone(observed);
          observation.previewNodeStable = true;
          observation.associationStable = true;
        }
      } catch (error) {
        associationInvalid = true;
        throw error;
      }
      terminalState = 'complete';
      // Neither callers nor stage observers receive the private pinned array.
      return structuredClone(items);
    } finally {
      try {
        context.terminalDiagnostic?.({ ...observation, state: terminalState });
      } catch {
        // Diagnostics never change the original result or exception.
      }
    }
  }
  async function inspect(): Promise<CoverPageObservation> {
    await guard();
    const p = context.currentPage(),
      e = await context.readEditor(proof);
    if (!e.known) fail('PAGE_CHANGED', 'cover-editor-unknown');
    let observedItems: CoverPageObservation['items'] = [],
      settlement: CoverPageObservation['settlement'] = 'unknown',
      result: CoverPageObservation['result'] = null;
    let currentMode: typeof mode | null = mode ?? (await region(p)).mode;
    if (!opened) {
      if (
        (await p.locator(modalSelector + ':visible').count()) ||
        !(await empty((await region(p)).slots))
      )
        fail('PAGE_CHANGED', 'cover-not-empty');
      settlement = 'settled';
    } else if (proof && !uploadAttempted) {
      if (!input) return fail('PAGE_CHANGED');
      await same(input, p.locator(modalSelector).locator('input[type=file]'));
      if (
        !(await input.evaluate(
          (e) =>
            e instanceof HTMLInputElement &&
            !e.disabled &&
            e.files?.length === 0,
        ))
      )
        fail('PAGE_CHANGED', 'cover-input-not-empty');
      if (
        await proof.modal.$('img,[role=progressbar],[aria-busy=true],progress')
      )
        fail('PAGE_CHANGED', 'cover-preselection-work');
      settlement = 'settled';
    } else if (proof) {
      const found = await terminal();
      if (found) {
        observedItems = found;
        settlement = 'settled';
        result = 'complete';
      }
    } else if (closed) {
      const cover = await readProductionLocalCover(p);
      if (cover.known && !cover.pendingUploads) {
        if (closed === 'cancelled' && cover.mode === 'none')
          settlement = 'settled';
        if (
          closed === 'confirmed' &&
          cover.mode === mode &&
          JSON.stringify(cover.items) ===
            JSON.stringify(
              items.map(({ position, resourceKey, loaded }) => ({
                position,
                resourceKey,
                loaded,
              })),
            )
        ) {
          settlement = 'settled';
          result = 'complete';
          observedItems = items;
        }
      }
      currentMode = mode ?? null;
    }
    // Cover-layer closure cannot erase a separately observed active upload.
    if (e.pendingUploads) settlement = 'pending';
    return {
      generation: context.generation() ?? '',
      editor: { ...e, pendingUploads: settlement !== 'settled' },
      modal: proof ? 'owned' : 'closed',
      settlement,
      mode: currentMode,
      result,
      libraryChecked: await library(),
      items: observedItems,
    };
  }
  async function stage(name: CoverStage) {
    if (context.stages)
      await context.stages.pause(
        name,
        structuredClone(await inspect()),
        async () => structuredClone(await inspect()),
      );
    // Release must recheck the pinned association, not only page ownership.
    await inspect();
  }
  async function modalButton(name: '确定' | '取消') {
    if (!proof) return fail('PAGE_CHANGED');
    const button = context
      .currentPage()
      .locator(modalSelector)
      .getByRole('button', { name, exact: true });
    if (
      (await button.count()) !== 1 ||
      !(await button.isVisible()) ||
      !(await button.isEnabled()) ||
      !(await button.evaluate(
        (e) => e instanceof HTMLButtonElement && !e.closest('a,[role=link]'),
      ))
    )
      return fail('PAGE_CHANGED', 'cover-footer-unverified');
    return button;
  }
  async function closeOwned(name: '确定' | '取消') {
    if (name === '确定') await stage('before-confirm');
    const attached = proof
      ? await proof.modal
          .evaluate(
            (element) =>
              element.isConnected && element.getClientRects().length > 0,
          )
          .catch(() => false)
      : false;
    if (name === '取消' && proof && !attached) {
      // The platform already took the modal away. No click is possible, but the
      // attempt is still explicitly closed and read back before any retry.
      if (!uploadAttempted) fail('PAGE_CHANGED', 'cover-cancel-before-upload');
      if (cancelAttempted)
        fail('PAGE_CHANGED', 'cover-action-already-attempted');
      cancelAttempted = true;
      proof = undefined;
      closed = 'cancelled';
      await disposeSelection();
      const after = await inspect();
      if (after.settlement !== 'settled')
        fail('PAGE_CHANGED', 'cover-close-readback');
      return;
    }
    const before = await inspect();
    if (name === '确定') {
      if (
        before.settlement !== 'settled' ||
        before.result !== 'complete' ||
        before.items.length !== 1
      )
        fail('PAGE_CHANGED', 'cover-terminal-unverified');
      if (before.libraryChecked !== false)
        fail('PAGE_CHANGED', 'cover-library-unverified');
    } else if (!uploadAttempted) {
      fail('PAGE_CHANGED', 'cover-cancel-before-upload');
    }
    if (name === '确定' ? confirmAttempted : cancelAttempted)
      fail('PAGE_CHANGED', 'cover-action-already-attempted');
    const button = await modalButton(name),
      buttonNode = await handle(button),
      owned = proof!;
    // Snapshot and actual checkbox node are reread after any external stage gate.
    await context.stages?.reserve(name === '确定' ? 'confirm' : 'cancel');
    const fresh = await inspect();
    if (!sameCoverObservation(before, fresh))
      fail('PAGE_CHANGED', 'cover-confirm-drift');
    await same(buttonNode, await modalButton(name));
    if (name === '确定') confirmAttempted = true;
    else cancelAttempted = true;
    context.invalidateInspection();
    await buttonNode.click({ timeout: waits.imageAction });
    await context
      .currentPage()
      .waitForFunction(
        ({ modal, wrapper, mask }) =>
          ![modal, wrapper, mask].some((n) => n.isConnected),
        { modal: owned.modal, wrapper: owned.wrapper, mask: owned.mask },
        { timeout: waits.settleImage },
      );
    proof = undefined;
    closed = name === '确定' ? 'confirmed' : 'cancelled';
    await disposeSelection();
    const after = await inspect();
    if (
      after.settlement !== 'settled' ||
      (name === '确定' && after.result !== 'complete')
    )
      fail('PAGE_CHANGED', 'cover-close-readback');
    if (name === '确定') await stage('after-cover-review');
  }
  return {
    guard,
    inspect,
    async open(nextMode) {
      const started = performance.now();
      let openPhase: CoverOpenPhase = 'guard';
      let finishClickObservation:
        Awaited<ReturnType<typeof observeCoverClick>> | undefined;
      const record = (
        status: CoverOpenDiagnostic['status'],
        error?: unknown,
      ) => {
        try {
          context.openDiagnostic?.({
            phase: openPhase,
            status,
            elapsedMs: performance.now() - started,
            ...(status === 'failed'
              ? { exceptionCategory: exceptionCategory(error) }
              : {}),
            ...(status === 'failed' &&
            openPhase === 'slot-click' &&
            exceptionCategory(error) === 'timeout'
              ? { clickBlocker: clickBlocker(error) }
              : {}),
          });
        } catch {
          /* Diagnostics never change the original operation or exception. */
        }
      };
      const next = (nextPhase: CoverOpenPhase) => {
        record('returned');
        openPhase = nextPhase;
        record('start');
      };
      record('start');
      try {
        if (opened) {
          if (closed !== 'cancelled')
            fail('PAGE_CHANGED', 'cover-open-already-attempted');
          // A cancelled attempt may be retried once. Per-attempt evidence is
          // discarded; the editor identity captured by the first open survives.
          try {
            await previewNode?.dispose();
            await libraryNode?.dispose();
          } catch {
            /* A stale preview handle is already detached. */
          }
          previewNode = undefined;
          libraryNode = undefined;
          opened = false;
          uploadAttempted = false;
          confirmAttempted = false;
          cancelAttempted = false;
          uncheckAttempted = false;
          closed = undefined;
          proof = undefined;
          files = undefined;
          items = [];
          associationInvalid = false;
          terminalCheck = 'cover-terminal-unverified';
        }
        await guard();
        const p = context.currentPage();
        generation = context.generation();
        epoch = await p.evaluate(() => performance.timeOrigin);
        if (!generation) fail('PAGE_CHANGED');
        next('read-editor');
        const e = await context.readEditor();
        if (
          !e.known ||
          !e.contextKey ||
          !e.editorUrl ||
          !e.store ||
          e.pendingUploads
        )
          fail('PAGE_CHANGED', 'cover-editor-unknown');
        editorBinding = structuredClone(e);
        next('capture-nodes');
        titleNode = await handle(p.locator('textarea:visible'));
        bodyNode = await handle(p.locator(bodySelector + ':visible'));
        next('capture-region');
        const r = await region(p);
        slotsNode = await handle(r.slots);
        mode = r.mode;
        if (
          (await p.locator(modalSelector + ':visible').count()) ||
          !(await empty(r.slots))
        )
          fail('PAGE_CHANGED', 'cover-not-empty');
        if (mode !== nextMode) {
          next('switch-mode');
          const target = nextMode === 'single' ? r.sl : r.tl,
            retained = await handle(target);
          await context.stages?.reserve('mode');
          await guard();
          await same(retained, target);
          await retained.click({ timeout: waits.imageAction });
          mode = nextMode;
          await guard();
        }
        next('prepare-slot');
        const slot = r.slots.locator(':scope > .article-cover-add'),
          slotNode = await handle(slot);
        await context.stages?.reserve('open');
        await guard();
        if (!(await empty(r.slots))) fail('PAGE_CHANGED', 'cover-slot-drift');
        await same(slotNode, slot);
        const position = await coverClickPosition(slotNode);
        await guard();
        if (!(await empty(r.slots))) fail('PAGE_CHANGED', 'cover-slot-drift');
        await same(slotNode, slot);
        opened = true;
        context.invalidateInspection();
        next('slot-click');
        if (context.clickDiagnostic)
          finishClickObservation = await observeCoverClick(
            slotNode,
            modalSelector,
            context.clickDiagnostic,
          );
        try {
          await slotNode.click({ position, timeout: waits.imageAction });
        } catch (error) {
          if (exceptionCategory(error) !== 'timeout') throw error;
          // A dispatched click can lose its acknowledgement. Observe only;
          // never replay the single-use open action. Ordinary structure and
          // ownership checks below still precede every further platform action.
          const currentModal = p.locator(modalSelector + ':visible');
          if ((await currentModal.count()) !== 1) throw error;
        }
        next('modal-visible');
        const modal = p.locator(modalSelector + ':visible');
        await modal.waitFor({ state: 'visible', timeout: waits.imageAction });
        next('modal-structure');
        if (
          (await modal.getByText('上传图片', { exact: true }).count()) !== 1 ||
          (await modal
            .getByRole('button', { name: '选择图片', exact: true })
            .count()) !== 1
        )
          fail('PAGE_CHANGED', 'cover-picker-shape');
        next('modal-handles');
        const modalNode = await handle(modal),
          wrapper = modal.locator(
            'xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," arco-modal-wrapper ") or contains(concat(" ",normalize-space(@class)," ")," ant-modal-wrap ")][1]',
          );
        const mask = wrapper
          .locator('..')
          .locator(':scope > .arco-modal-mask,:scope > .ant-modal-mask');
        proof = Object.freeze({
          page: p,
          generation: generation!,
          epoch: epoch!,
          modal: modalNode,
          wrapper: await handle(wrapper),
          mask: await handle(mask),
        });
        input = await handle(modal.locator('input[type=file]'));
        next('inspect');
        await inspect();
        record('returned');
        await finishClickObservation?.(false).catch(() => {});
      } catch (error) {
        await finishClickObservation?.(true).catch(() => {});
        record('failed', error);
        throw error;
      }
    },
    async upload(raw) {
      if (mode === 'triple')
        fail('INPUT_UNSUPPORTED', 'cover-triple-association-unverified');
      if (uploadAttempted || !opened || !proof || !input || !mode)
        fail('PAGE_CHANGED', 'cover-upload-already-attempted');
      const parsed = CoverUploadInputSchema.safeParse({ mode, files: raw });
      if (
        !parsed.success ||
        parsed.data.files.some(
          (f) =>
            createHash('sha256').update(f.bytes).digest('hex') !== f.sha256,
        )
      )
        fail('INPUT_UNSUPPORTED');
      const before = await inspect();
      if (before.settlement !== 'settled') fail('PAGE_CHANGED');
      await context.stages?.reserve('upload');
      const fresh = await inspect();
      if (!sameCoverObservation(before, fresh))
        fail('PAGE_CHANGED', 'cover-upload-drift');
      files = parsed.data!.files.map((f) => ({
        ...f,
        bytes: new Uint8Array(f.bytes),
      }));
      uploadAttempted = true;
      context.invalidateInspection();
      // Capture the actual File objects before the platform's change handler
      // clears/unmounts its input. This observer never changes the selection.
      selectionCapture = await captureUploadSelection(input!);
      await input!.setInputFiles(
        files.map((f) => ({
          name: f.assetKey + (f.mime === 'image/png' ? '.png' : '.jpg'),
          mimeType: f.mime,
          buffer: Buffer.from(f.bytes),
        })),
        { timeout: waits.imageAction },
      );
      fileObjects = await selectionCapture.evaluateHandle(
        (capture) => capture.files,
      );
      const selected = await fileObjects.evaluate(async (selected) =>
        Promise.all(
          selected.map(async (f) => ({
            size: f.size,
            mime: f.type,
            digest: Array.from(
              new Uint8Array(
                await crypto.subtle.digest('SHA-256', await f.arrayBuffer()),
              ),
            )
              .map((b) => b.toString(16).padStart(2, '0'))
              .join(''),
          })),
        ),
      );
      if (
        selected.length !== files.length ||
        selected.some(
          (s, i) =>
            s.size !== files![i]!.bytes.length ||
            s.mime !== files![i]!.mime ||
            s.digest !== files![i]!.sha256,
        )
      )
        fail('PAGE_CHANGED', 'cover-selected-file-mismatch');
      if (
        !(await selectionCapture.evaluate(
          (capture) =>
            !capture.invalid &&
            capture.inputCount === 1 &&
            capture.changeCount === 1,
        ))
      )
        fail('PAGE_CHANGED', 'cover-selected-file-mismatch');
      // The captured File bytes are verified. A later reset/unmount is not
      // another selection; the observer stays live to reject second signals.
      proof = Object.freeze({ ...proof!, selectedFileVerified: true });
      await guard();
      await stage('after-selection');
    },
    async waitForUpload(): Promise<CoverUploadTerminal> {
      if (!proof) fail('PAGE_CHANGED', 'cover-upload-not-open');
      // Completion copy, progress teardown and preview mounting/loading may
      // arrive in any order. Keep all predicates in one bounded observation loop
      // and pin identity only at the first fully evidenced association.
      const deadline = Date.now() + waits.cover;
      for (;;) {
        await guard();
        const attached = await proof!.modal
          .evaluate(
            (element) =>
              element.isConnected && element.getClientRects().length > 0,
          )
          .catch(() => false);
        if (!attached) return 'incomplete';
        const value = await inspect();
        if (
          terminalCheck === 'cover-selected-file-not-retained' ||
          terminalCheck === 'cover-terminal-resource-invalid'
        )
          fail('PAGE_CHANGED', terminalCheck);
        if (terminalState === 'rejected') return 'rejected';
        if (value.settlement === 'settled' && value.result === 'complete') {
          await stage('after-upload-review');
          return 'complete';
        }
        if (Date.now() >= deadline)
          return terminalHasPreview ? 'incomplete' : 'timeout';
        await new Promise<void>((resolve) => setTimeout(resolve, 1000));
      }
    },
    async uncheckLibrary() {
      if (uncheckAttempted) fail('PAGE_CHANGED');
      const state = await inspect();
      if (
        state.settlement !== 'settled' ||
        state.result !== 'complete' ||
        state.libraryChecked !== true ||
        !libraryNode
      )
        fail('PAGE_CHANGED', 'cover-library-unverified');
      await context.stages?.reserve('uncheck');
      const fresh = await inspect();
      if (!sameCoverObservation(state, fresh))
        fail('PAGE_CHANGED', 'cover-library-drift');
      uncheckAttempted = true;
      context.invalidateInspection();
      await libraryNode!.setChecked(false, { timeout: waits.imageAction });
      if ((await library()) !== false)
        fail('PAGE_CHANGED', 'cover-library-unverified');
      await stage('after-library-review');
    },
    dispose: disposeSelection,
    confirm: () => closeOwned('确定'),
    cancel: () => closeOwned('取消'),
  };
}
