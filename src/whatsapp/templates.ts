/**
 * Définition des modèles WhatsApp de Peuks, prête à soumettre à Meta
 * (scripts/meta-templates.ts). Les textes sont dans src/messages/fr.ts (`modeles`).
 *
 * Chaque modèle a deux versions qui disent la même chose :
 * - modèle Meta (fenêtre de 24 h fermée) : payant, catégorie utility ;
 * - message libre à boutons (fenêtre ouverte) : gratuit dans le quota de 1 000 / mois.
 * L'envoi intelligent (smart-send.ts) choisit.
 */
import { modeles, remplir } from '../messages/fr.js';
import { LIMITS } from './limits.js';
import type { FreeContent, OutboundContent } from './payloads.js';

export const TEMPLATE_LANGUAGE = 'fr';

/** Limites des modèles (doc Meta « Components », vérifiée le 15/12/2026). */
export const TEMPLATE_LIMITS = { body: 1024, quickReplyText: 25, maxQuickReplies: 10, name: 512 } as const;

export type TemplateKey = keyof typeof modeles;

export interface TemplateDef {
  key: TemplateKey;
  /** Nom chez Meta (minuscules, chiffres, « _ »). */
  name: string;
  category: 'UTILITY';
  body: string;
  buttons: readonly string[];
  examples: Readonly<Record<string, string>>;
}

const def = (key: TemplateKey, name: string): TemplateDef => ({
  key,
  name,
  category: 'UTILITY',
  body: modeles[key].corps,
  buttons: modeles[key].boutons,
  examples: modeles[key].exemples,
});

export const TEMPLATES = {
  rappelVeille: def('rappelVeille', 'peuks_rappel_veille'),
  confirmationMatin: def('confirmationMatin', 'peuks_confirmation_matin'),
  alerteRetard: def('alerteRetard', 'peuks_alerte_retard'),
  placeLiberee: def('placeLiberee', 'peuks_place_liberee'),
  imprevu: def('imprevu', 'peuks_imprevu'),
  verifRetard: def('verifRetard', 'peuks_verif_retard'),
  retardClient: def('retardClient', 'peuks_retard_client'),
  rdvAnnuleBarber: def('rdvAnnuleBarber', 'peuks_rdv_annule'),
  bilanSemaine: def('bilanSemaine', 'peuks_bilan_semaine'),
  bilanGerant: def('bilanGerant', 'peuks_bilan_gerant'),
  bilanFauteuils: def('bilanFauteuils', 'peuks_bilan_fauteuils'),
} satisfies Record<TemplateKey, TemplateDef>;

/** Variables du texte, dans l'ordre d'apparition. */
export function templateVariables(body: string): string[] {
  return [...body.matchAll(/\{\{([^}]*)\}\}/g)].map((m) => m[1]!);
}

/** Problèmes qui feraient refuser le modèle par Meta (ou casseraient la version message libre). */
export function templateProblems(t: TemplateDef): string[] {
  const problems: string[] = [];
  if (!/^[a-z0-9_]+$/.test(t.name) || t.name.length > TEMPLATE_LIMITS.name) problems.push(`nom invalide : ${t.name}`);
  if (t.body.length > TEMPLATE_LIMITS.body) problems.push(`texte trop long (${t.body.length})`);
  const trimmed = t.body.trim();
  if (trimmed.startsWith('{{')) problems.push('le texte commence par une variable');
  // Meta refuse aussi une variable suivie seulement d'une ponctuation (« … à {{heure}}. »),
  // constaté à la soumission du 15/12/2026. Avec une parenthèse (« (RDV de {{heure}}). »), il accepte.
  if (/\}\}[\s.,;:!?…]*$/.test(trimmed)) problems.push('le texte finit par une variable');
  const vars = templateVariables(t.body);
  for (const v of vars) if (!/^[a-z_]+$/.test(v)) problems.push(`variable invalide : {{${v}}}`);
  if (new Set(vars).size !== vars.length) problems.push('variable en double');
  for (const v of vars) if (!t.examples[v]) problems.push(`pas d'exemple pour {{${v}}}`);
  for (const k of Object.keys(t.examples)) if (!vars.includes(k)) problems.push(`exemple sans variable : ${k}`);
  // Version message libre : 3 boutons de 20 caractères max (message interactif).
  if (t.buttons.length > LIMITS.buttons.maxButtons) problems.push(`plus de ${LIMITS.buttons.maxButtons} boutons`);
  for (const b of t.buttons) {
    if (b.length > Math.min(TEMPLATE_LIMITS.quickReplyText, LIMITS.buttons.buttonTitle)) problems.push(`bouton trop long : ${b}`);
  }
  return problems;
}

/** Corps de la requête POST /{WABA_ID}/message_templates. */
export function creationPayload(t: TemplateDef): Record<string, unknown> {
  const components: Record<string, unknown>[] = [
    {
      type: 'BODY',
      text: t.body,
      example: {
        body_text_named_params: templateVariables(t.body).map((v) => ({ param_name: v, example: t.examples[v] })),
      },
    },
  ];
  if (t.buttons.length > 0) {
    components.push({ type: 'BUTTONS', buttons: t.buttons.map((text) => ({ type: 'QUICK_REPLY', text })) });
  }
  return { name: t.name, language: TEMPLATE_LANGUAGE, category: t.category, parameter_format: 'NAMED', components };
}

export interface TemplateMessage {
  def: TemplateDef;
  /** Valeur de chaque variable. */
  params: Record<string, string>;
  /** Identifiant renvoyé par chaque bouton quand le client clique (même ordre que `def.buttons`). */
  buttonIds: string[];
}

function checkMessage(m: TemplateMessage): void {
  const vars = templateVariables(m.def.body);
  const missing = vars.filter((v) => !m.params[v]);
  if (missing.length > 0) throw new Error(`Modèle ${m.def.name} : variables manquantes ${missing.join(', ')}`);
  if (m.buttonIds.length !== m.def.buttons.length) {
    throw new Error(`Modèle ${m.def.name} : ${m.def.buttons.length} boutons attendus, ${m.buttonIds.length} identifiants reçus`);
  }
  for (const [k, v] of Object.entries(m.params)) {
    // Prudence : une valeur de variable sur une seule ligne, sans tabulation ni grands blancs.
    if (/[\n\t]| {4,}/.test(v)) throw new Error(`Modèle ${m.def.name} : valeur de {{${k}}} invalide (retour à la ligne ou espaces)`);
  }
}

/** Version « modèle Meta » (fenêtre fermée). */
export function templateContent(m: TemplateMessage): OutboundContent {
  checkMessage(m);
  return {
    type: 'template',
    name: m.def.name,
    language: TEMPLATE_LANGUAGE,
    params: templateVariables(m.def.body).map((v) => ({ name: v, value: m.params[v]! })),
    buttonPayloads: m.buttonIds,
  };
}

/** Version « message libre » (fenêtre ouverte) : même texte, mêmes boutons. */
export function freeContent(m: TemplateMessage): FreeContent {
  checkMessage(m);
  const body = remplir(m.def.body, m.params);
  if (m.def.buttons.length === 0) return { type: 'text', body };
  return { type: 'buttons', body, buttons: m.def.buttons.map((title, i) => ({ id: m.buttonIds[i]!, title })) };
}
