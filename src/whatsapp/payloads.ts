/**
 * Construction des messages au format de la WhatsApp Cloud API, avec contrôle des limites
 * AVANT l'appel à Meta (un message trop long est refusé ici, pas chez Meta).
 */
import { assertMaxLength, LIMITS, WhatsAppLimitError } from './limits.js';

export interface ReplyButton {
  id: string;
  title: string;
}

export interface ListRow {
  id: string;
  title: string;
  description?: string;
}

export interface ListSection {
  title?: string;
  rows: ListRow[];
}

export type OutboundContent =
  | { type: 'text'; body: string }
  | { type: 'buttons'; body: string; buttons: ReplyButton[]; footer?: string }
  | { type: 'list'; body: string; buttonLabel: string; sections: ListSection[]; header?: string; footer?: string };

export function buildPayload(to: string, content: OutboundContent): Record<string, unknown> {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };

  switch (content.type) {
    case 'text': {
      assertMaxLength(content.body, LIMITS.text.body, 'Texte');
      return { ...base, type: 'text', text: { body: content.body, preview_url: false } };
    }

    case 'buttons': {
      const L = LIMITS.buttons;
      assertMaxLength(content.body, L.body, 'Texte du message à boutons');
      if (content.footer !== undefined) assertMaxLength(content.footer, L.footer, 'Pied de message');
      if (content.buttons.length < 1 || content.buttons.length > L.maxButtons) {
        throw new WhatsAppLimitError(`Il faut entre 1 et ${L.maxButtons} boutons (reçu ${content.buttons.length})`);
      }
      const ids = new Set<string>();
      for (const b of content.buttons) {
        assertMaxLength(b.title, L.buttonTitle, `Bouton « ${b.title} »`);
        assertMaxLength(b.id, L.buttonId, `Identifiant du bouton « ${b.title} »`);
        if (ids.has(b.id)) throw new WhatsAppLimitError(`Identifiant de bouton en double : ${b.id}`);
        ids.add(b.id);
      }
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: content.body },
          ...(content.footer ? { footer: { text: content.footer } } : {}),
          action: {
            buttons: content.buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })),
          },
        },
      };
    }

    case 'list': {
      const L = LIMITS.list;
      assertMaxLength(content.body, L.body, 'Texte de la liste');
      assertMaxLength(content.buttonLabel, L.buttonLabel, 'Bouton de la liste');
      if (content.header !== undefined) assertMaxLength(content.header, L.header, 'Titre de la liste');
      if (content.footer !== undefined) assertMaxLength(content.footer, L.footer, 'Pied de la liste');
      if (content.sections.length < 1 || content.sections.length > L.maxSections) {
        throw new WhatsAppLimitError(`Il faut entre 1 et ${L.maxSections} sections`);
      }
      const totalRows = content.sections.reduce((n, s) => n + s.rows.length, 0);
      if (totalRows < 1 || totalRows > L.maxRows) {
        throw new WhatsAppLimitError(`Il faut entre 1 et ${L.maxRows} lignes au total (reçu ${totalRows})`);
      }
      const ids = new Set<string>();
      for (const s of content.sections) {
        if (content.sections.length > 1 && !s.title) {
          throw new WhatsAppLimitError('Chaque section doit avoir un titre quand il y en a plusieurs');
        }
        if (s.title !== undefined) assertMaxLength(s.title, L.sectionTitle, 'Titre de section');
        for (const r of s.rows) {
          assertMaxLength(r.title, L.rowTitle, `Ligne « ${r.title} »`);
          assertMaxLength(r.id, L.rowId, `Identifiant de la ligne « ${r.title} »`);
          if (r.description !== undefined) assertMaxLength(r.description, L.rowDescription, 'Description de ligne');
          if (ids.has(r.id)) throw new WhatsAppLimitError(`Identifiant de ligne en double : ${r.id}`);
          ids.add(r.id);
        }
      }
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'list',
          ...(content.header ? { header: { type: 'text', text: content.header } } : {}),
          body: { text: content.body },
          ...(content.footer ? { footer: { text: content.footer } } : {}),
          action: {
            button: content.buttonLabel,
            sections: content.sections.map((s) => ({
              ...(s.title ? { title: s.title } : {}),
              rows: s.rows.map((r) => ({
                id: r.id,
                title: r.title,
                ...(r.description ? { description: r.description } : {}),
              })),
            })),
          },
        },
      };
    }
  }
}
