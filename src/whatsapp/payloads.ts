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
  | { type: 'list'; body: string; buttonLabel: string; sections: ListSection[]; header?: string; footer?: string }
  /** Un bouton qui ouvre un lien (aucun webhook au clic). */
  | { type: 'cta_url'; body: string; buttonLabel: string; url: string }
  /** Un bouton qui ouvre le formulaire de réservation (WhatsApp Flows), relié au client par `token`. */
  | { type: 'flow'; body: string; footer: string; buttonLabel: string; flowId: string; token: string }
  /**
   * Modèle Meta approuvé (fenêtre de 24 h fermée). Variables NOMMÉES ; chaque bouton « réponse
   * rapide » renvoie son payload quand le client clique (webhook de type « button »).
   */
  | {
      type: 'template';
      name: string;
      language: string;
      params: { name: string; value: string }[];
      buttonPayloads: string[];
    };

/** Message libre (texte, boutons, liste) : tout sauf un modèle. Possible seulement dans la fenêtre de 24 h. */
export type FreeContent = Exclude<OutboundContent, { type: 'template' }>;

export function buildPayload(to: string, content: OutboundContent): Record<string, unknown> {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };

  switch (content.type) {
    case 'template': {
      for (const p of content.buttonPayloads) assertMaxLength(p, LIMITS.buttons.buttonId, 'Payload de bouton du modèle');
      const components: Record<string, unknown>[] = [];
      if (content.params.length > 0) {
        components.push({
          type: 'body',
          parameters: content.params.map((p) => ({ type: 'text', parameter_name: p.name, text: p.value })),
        });
      }
      // Format du payload de bouton « quick_reply » : pas trouvé en clair dans la doc Meta du
      // 15/12/2026 (format connu de l'API) ; à confirmer au 1er envoi réel (étape 4B).
      content.buttonPayloads.forEach((payload, i) => {
        components.push({ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload }] });
      });
      return { ...base, type: 'template', template: { name: content.name, language: { code: content.language }, components } };
    }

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

    case 'cta_url': {
      // Doc Meta « interactive CTA URL button », vérifiée le 23/12/2026.
      assertMaxLength(content.body, LIMITS.buttons.body, 'Texte du message à lien');
      assertMaxLength(content.buttonLabel, LIMITS.buttons.buttonTitle, 'Bouton du lien');
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'cta_url',
          body: { text: content.body },
          action: { name: 'cta_url', parameters: { display_text: content.buttonLabel, url: content.url } },
        },
      };
    }

    case 'flow': {
      // Doc Meta « Sending a Flow », vérifiée le 24/12/2026.
      assertMaxLength(content.body, LIMITS.buttons.body, 'Texte du formulaire');
      assertMaxLength(content.footer, LIMITS.buttons.footer, 'Pied du formulaire');
      assertMaxLength(content.buttonLabel, LIMITS.buttons.buttonTitle, 'Bouton du formulaire');
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'flow',
          body: { text: content.body },
          footer: { text: content.footer },
          action: {
            name: 'flow',
            parameters: {
              flow_message_version: '3',
              flow_id: content.flowId,
              flow_cta: content.buttonLabel,
              flow_token: content.token,
              flow_action: 'data_exchange',
            },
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
