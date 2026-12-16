import { describe, expect, it } from 'vitest';
import { POOL_OPTIONS } from '../src/db/client.js';

describe('connexion à Supabase', () => {
  // Non-régression : avec l'empilement de requêtes de postgres.js, la page planning chargeait sans
  // fin après « Annuler ces RDV et prévenir » (requête bloquée dans le pooler « transaction »).
  it('n’empile jamais deux requêtes sur une même connexion', () => {
    expect(POOL_OPTIONS.max_pipeline).toBe(1);
    expect(POOL_OPTIONS.prepare).toBe(false);
  });
});
