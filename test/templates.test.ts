/**
 * Modèles WhatsApp : conformes aux règles de Meta (pas de variable au début ni à la fin, noms de
 * variables, boutons), demande de création au bon format, script de soumission.
 */
import { describe, expect, it } from 'vitest';
import { modeles, remplir } from '../src/messages/fr.js';
import { buildPayload } from '../src/whatsapp/payloads.js';
import { createTemplateApi, isRecategorized } from '../src/whatsapp/template-api.js';
import { creationPayload, freeContent, templateContent, templateProblems, TEMPLATES, type TemplateDef } from '../src/whatsapp/templates.js';

describe('modèles de Peuks', () => {
  it('les 10 modèles respectent les règles de Meta', () => {
    expect(Object.keys(TEMPLATES)).toHaveLength(10);
    for (const t of Object.values(TEMPLATES)) expect(templateProblems(t), t.name).toEqual([]);
  });

  it('détecte un texte qui commence ou finit par une variable, ou une variable mal nommée', () => {
    const base: TemplateDef = { ...TEMPLATES.alerteRetard };
    expect(templateProblems({ ...base, body: '{{barber}} a du retard.', examples: { barber: 'K' } })).toContain('le texte commence par une variable');
    expect(templateProblems({ ...base, body: 'Retard de {{barber}}', examples: { barber: 'K' } })).toContain('le texte finit par une variable');
    // Refusé par Meta le 15/12/2026 : une simple ponctuation après la variable ne suffit pas.
    expect(templateProblems({ ...base, body: 'Prochain client à {{barber}}.', examples: { barber: 'K' } })).toContain('le texte finit par une variable');
    expect(templateProblems({ ...base, body: 'RDV de {{barber}}). Merci', examples: { barber: 'K' } })).not.toContain('le texte finit par une variable');
    expect(templateProblems({ ...base, body: 'Retard de {{Barber}} ok', examples: { Barber: 'K' } })).toContain('variable invalide : {{Barber}}');
    expect(templateProblems({ ...base, buttons: ['Un bouton beaucoup trop long'] })[0]).toMatch(/bouton trop long/);
  });

  it('textes demandés par le porteur du projet', () => {
    expect(modeles.confirmationMatin.corps).toBe(
      "Ton RDV de {{heure}} avec {{barber}} n'est pas confirmé. Sans réponse avant {{heure_limite}}, ta place est libérée.",
    );
    expect(modeles.placeLiberee.corps).toContain("Tu es sur la liste d'attente de {{barber}}.");
    expect(modeles.alerteRetard.corps).toContain('viens plutôt vers {{nouvelle_heure}}.');
  });

  it('demande de création au format Meta (catégorie UTILITY, variables nommées, exemples, réponses rapides)', () => {
    expect(creationPayload(TEMPLATES.rappelVeille)).toEqual({
      name: 'peuks_rappel_veille',
      language: 'fr',
      category: 'UTILITY',
      parameter_format: 'NAMED',
      components: [
        {
          type: 'BODY',
          text: 'Rappel : RDV demain à {{heure}} avec {{barber}} ({{prestation}}). Tu viens ?',
          example: {
            body_text_named_params: [
              { param_name: 'heure', example: '14h30' },
              { param_name: 'barber', example: 'Karim' },
              { param_name: 'prestation', example: 'coupe + barbe' },
            ],
          },
        },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Je viens' }, { type: 'QUICK_REPLY', text: "J'annule" }] },
      ],
    });
    expect(creationPayload(TEMPLATES.alerteRetard).components).toHaveLength(1);
  });

  it('version modèle et version libre disent la même chose ; une variable manquante est refusée', () => {
    const m = { def: TEMPLATES.retardClient, params: { client: 'Sami', minutes: '10', heure: '15h' }, buttonIds: ['a', 'b', 'c'] };
    const free = freeContent(m);
    expect(free).toEqual({
      type: 'buttons',
      body: 'Retard client : Sami a 10 min de retard (RDV de 15h).',
      buttons: [
        { id: 'a', title: 'Je le prends' },
        { id: 'b', title: 'Après le suivant' },
        { id: 'c', title: 'Il reprend RDV' },
      ],
    });
    expect(() => buildPayload('33600000001', free)).not.toThrow();
    expect(() => buildPayload('33600000001', templateContent(m))).not.toThrow();
    expect(() => templateContent({ ...m, params: { client: 'Sami' } })).toThrow(/variables manquantes/);
    expect(() => templateContent({ ...m, params: { ...m.params, client: 'Sa\nmi' } })).toThrow(/invalide/);
    expect(() => remplir('{{x}}', {})).toThrow();
  });
});

describe('API des modèles (faux Meta)', () => {
  it('liste avec pagination, crée, et repère un modèle reclassé en marketing', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const pages = [
      { data: [{ id: '1', name: 'peuks_rappel_veille', language: 'fr', status: 'APPROVED', category: 'UTILITY' }], paging: { next: 'https://graph.facebook.com/next' } },
      { data: [{ id: '2', name: 'peuks_imprevu', language: 'fr', status: 'APPROVED', category: 'MARKETING' }] },
    ];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (init.method === 'POST') return new Response(JSON.stringify({ id: '9', status: 'PENDING', category: 'UTILITY' }), { status: 200 });
      return new Response(JSON.stringify(pages.shift()), { status: 200 });
    }) as unknown as typeof fetch;
    const api = createTemplateApi({ version: 'v27.0', accessToken: 'tok', wabaId: 'WABA', fetchFn });
    const list = await api.list();
    expect(list.map((t) => t.name)).toEqual(['peuks_rappel_veille', 'peuks_imprevu']);
    expect(calls[0]!.url).toMatch(/^https:\/\/graph\.facebook\.com\/v27\.0\/WABA\/message_templates\?fields=/);
    expect(isRecategorized(list[1]!.category)).toBe(true);
    const created = await api.create(TEMPLATES.imprevu);
    expect(created).toEqual({ id: '9', status: 'PENDING', category: 'UTILITY' });
    expect(JSON.parse(String(calls[2]!.init.body))).toMatchObject({ name: 'peuks_imprevu', category: 'UTILITY' });
  });

  it('transmet le message d’erreur de Meta', async () => {
    const fetchFn = (async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid parameter', error_user_msg: 'Le texte finit par une variable', code: 100 } }), { status: 400 })) as unknown as typeof fetch;
    const api = createTemplateApi({ version: 'v27.0', accessToken: 'tok', wabaId: 'WABA', fetchFn });
    await expect(api.create(TEMPLATES.imprevu)).rejects.toThrow('Le texte finit par une variable');
  });
});
