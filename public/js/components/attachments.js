/**
 * Attachments on a request.
 *
 * Optional, and the panel says so — most requests have none. What it does not leave
 * ambiguous is the consequence: anything attached here is sent with the approval email,
 * which is the whole reason people want it. An approver reading on a phone should not have
 * to sign in to see the quotation the request depends on.
 *
 * Uploads are checked against the server's own limits *before* the file is read, so an
 * oversized file is refused instantly instead of after a slow round trip. The server
 * re-checks — the browser is not a validator, it is a courtesy.
 */

import { h, clear, mount } from '../dom.js';
import { t } from '/shared/copy.js';
import { fileSize, dateTime, date } from '/shared/format.js';
import { api } from '../api.js';
import { config } from '../store.js';
import { toast, toastError, toastApiError } from './toast.js';
import { confirmAction } from './modal.js';
import { emptyState } from './empty-state.js';
import { icon, iconButton } from './icons.js';
import { isTouch } from '../phone.js';

/**
 * @param {object} options
 *   requestId
 *   attachments: metadata array (never the bytes)
 *   readOnly: render the list without upload or remove controls
 *   embedded: render inside another card, without its own frame or heading level
 *   onChange(attachments): called after a successful add or remove
 */
export function attachmentPanel({
  requestId, attachments = [], invoice: initialInvoice = null,
  readOnly = false, embedded = false, onChange,
}) {
  const limits = config()?.attachments || { max_bytes: 5 * 1024 * 1024, max_files: 3 };
  let list = [...attachments];
  let invoice = initialInvoice;

  const body = h('div');
  const status = h('p', { class: 'help', role: 'status' });

  const fileInput = h('input', {
    type: 'file',
    class: 'sr-only',
    id: `attach-${requestId}`,
    multiple: true,
    /*
      A hint, not a rule.

      Nothing on the server restricts the type and nothing should start to: Hritik asked on
      8 Sep for Outlook emails to be attachable, and an allowlist that has to admit arbitrary
      .msg files is not much of a gate. This only points the file picker at what people
      actually attach, so the dialog opens on those instead of on everything.
    */
    accept: '.pdf,.png,.jpg,.jpeg,.gif,.webp,.msg,.eml,.doc,.docx,.xls,.xlsx,.txt',
    onChange: (event) => {
      const files = [...(event.target.files || [])];
      event.target.value = ''; // let the same file be picked again after a failure
      void addFiles(files);
    },
  });

  /*
    A photo, straight from the camera, on anything with one.

    The evidence a request needs is often a thing in front of the person — the damaged box,
    the invoice on the customer's desk — and "choose a file" on a phone means leaving the app
    to take the photo first. This opens the camera instead. Same upload, same limits.
  */
  const cameraInput = h('input', {
    type: 'file',
    class: 'sr-only',
    accept: 'image/*',
    capture: 'environment',
    tabindex: '-1',
    'aria-hidden': 'true',
    onChange: (event) => {
      const files = [...(event.target.files || [])];
      event.target.value = '';
      void addFiles(files);
    },
  });

  /** Attach a file, and on a touch screen take a photo — the same two answers everywhere. */
  function addButtons() {
    return h('div', { class: 'attach-actions' },
      h('button', {
        class: 'btn btn--sm btn--iconic',
        type: 'button',
        onClick: () => fileInput.click(),
      }, icon('clip', { size: 16 }), h('span', {}, t('request.addAttachment'))),
      isTouch() && h('button', {
        class: 'btn btn--sm btn--iconic',
        type: 'button',
        onClick: () => cameraInput.click(),
      }, icon('camera', { size: 16 }), h('span', {}, t('phone.takePhoto'))));
  }

  /** Read one file as base64 without the data: prefix the server would have to strip. */
  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
      reader.onload = () => {
        const result = String(reader.result || '');
        resolve(result.slice(result.indexOf(',') + 1));
      };
      reader.readAsDataURL(file);
    });
  }

  async function addFiles(files) {
    for (const file of files) {
      if (list.length >= limits.max_files) {
        toastError(t('validation.attachmentTooMany', { max: limits.max_files }));
        return;
      }
      if (file.size > limits.max_bytes) {
        toastError(t('validation.attachmentTooLarge', {
          name: file.name,
          size: fileSize(file.size),
          max: fileSize(limits.max_bytes),
        }));
        continue;
      }

      status.textContent = t('request.attachmentUploading', { name: file.name });
      try {
        const result = await api.addAttachment(requestId, {
          filename: file.name,
          content_type: file.type || 'application/octet-stream',
          content_base64: await readBase64(file),
        });
        list = [...list, result.attachment];
        // The server reads an invoice as it stores it, so the answer already knows whether
        // this file was one. Kept here so the note under the list is right straight away.
        if (result.invoice !== undefined) invoice = result.invoice || invoice;
        toast(t('request.attachmentAdded', { name: file.name }), { tone: 'ok' });
        paint();
        onChange?.(list);
      } catch (err) {
        toastApiError(err);
      } finally {
        status.textContent = '';
      }
    }
  }

  async function remove(attachment) {
    const yes = await confirmAction({
      title: t('request.removeAttachment', { name: attachment.filename }),
      body: t('common.cannotBeUndone'),
      confirmLabel: t('common.remove'),
      tone: 'bad',
    });
    if (!yes) return;
    try {
      await api.removeAttachment(requestId, attachment.id);
      list = list.filter((a) => a.id !== attachment.id);
      toast(t('request.attachmentRemoved', { name: attachment.filename }), { tone: 'ok' });
      paint();
      onChange?.(list);
    } catch (err) {
      toastApiError(err);
    }
  }

  function row(attachment) {
    return h('li', { class: 'attachment' },
      h('span', { class: 'attachment__glyph', 'aria-hidden': 'true' }, '⎙'),
      h('a', {
        class: 'attachment__name',
        href: `/api/requests/${encodeURIComponent(requestId)}/attachments/${encodeURIComponent(attachment.id)}`,
        target: '_blank',
        rel: 'noopener',
        // A phone shortens a long name to fit the row; the whole of it is here.
        title: attachment.filename,
      }, attachment.filename),
      h('span', { class: 'attachment__meta dim small' },
        fileSize(attachment.size),
        attachment.added_at && ` · ${dateTime(attachment.added_at)}`),
      !readOnly && iconButton('trash', {
        label: t('request.removeAttachment', { name: attachment.filename }),
        className: 'attachment__remove',
        size: 18,
        onClick: () => remove(attachment),
      }));
  }

  /*
    What the app got out of the attached invoice.

    Shown because a silent check is one nobody trusts. If the app has read an invoice and is
    about to warn that a product is missing from it, the requester has to be able to see
    *which* invoice it read and what it thinks is on it — otherwise the warning is an
    assertion they cannot check, and the first response to one of those is to ignore it.

    It is equally the place to say when nothing was checked. A scan parses to nothing, and
    "no problems found" would be a lie about a check that never ran.
  */
  function invoiceNote() {
    if (!invoice) return null;

    if (!invoice.readable) {
      return h('div', { class: 'flagbox flagbox--wait' },
        h('strong', {}, t('request.invoiceUnreadTitle')),
        h('p', {}, invoice.reason === 'NO_TEXT_LAYER'
          ? t('request.invoiceScanBody')
          : t('request.invoiceUnreadBody')));
    }

    const materials = (invoice.items || []).map((item) => item.material).filter(Boolean);
    return h('div', { class: 'flagbox flagbox--ok' },
      h('strong', {}, t('request.invoiceReadTitle', {
        number: invoice.invoice_number || invoice.filename,
      })),
      h('p', {}, t('request.invoiceReadBody', {
        date: invoice.invoice_date ? date(invoice.invoice_date) : '—',
        n: materials.length,
      })),
      materials.length
        ? h('p', { class: 'help mono' }, materials.join(', '))
        : null,
      (invoice.bill_to || []).length
        ? h('p', { class: 'help' }, t('request.invoiceMadeOutTo', {
          party: invoice.bill_to[0],
        }))
        : null);
  }

  function paint() {
    clear(body);

    if (!list.length) {
      // Embedded, an empty state would be a large graphic for something most requests do
      // not have. One button is the whole ask.
      mount(body, readOnly
        ? h('p', { class: 'dim small' }, t('detail.noAttachments'))
        : embedded
          ? addButtons()
          : emptyState({
            glyph: '⎙',
            title: t('request.attachmentEmpty'),
            body: t('request.attachmentEmptyBody'),
            action: { label: t('request.addAttachment'), onClick: () => fileInput.click() },
          }));
      return;
    }

    mount(body,
      h('ul', { class: 'attachment-list' }, ...list.map(row)),
      invoiceNote(),
      // Stated once the list is non-empty, because that is when it becomes true.
      h('p', { class: 'help' },
        h('span', { 'aria-hidden': 'true' }, '✉ '),
        t('request.attachmentInMail')),
      !readOnly && list.length < limits.max_files && addButtons());
  }

  paint();

  // Embedded, this is supporting evidence for the justification above it — a sub-block,
  // not a section of its own. Most requests have no attachments at all, and giving it a
  // full card gave it the same weight as the items.
  const wrap = h(embedded ? 'div' : 'section', {
    class: embedded ? 'subfield' : 'card',
    dataset: { anchor: 'attachments' },
  },
  h('div', { class: 'toolbar' },
    h(embedded ? 'div' : 'h2', { class: embedded ? 'label' : 'card__title' },
      t('request.sectionAttachments'),
      embedded && h('span', { class: 'label__opt' }, ` (${t('common.optional')})`)),
    h('span', { class: 'toolbar__spacer' }),
    !readOnly && h('span', { class: 'dim small' },
      t('request.attachmentLimits', {
        max: limits.max_files,
        size: fileSize(limits.max_bytes),
      }),
      // A phone's own picker shows what can be chosen; the list is desk furniture there.
      h('span', { class: 'desk-only' }, ' ', t('request.attachmentAccept')))),
  !readOnly && h('p', { class: 'help' }, t('request.attachmentsHint')),
  fileInput,
  cameraInput,
  body,
  status);

  wrap.getAttachments = () => list;
  return wrap;
}
