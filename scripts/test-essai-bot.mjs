// Tests du robot de demande d'essai par WhatsApp (supabase/functions/gm-whatsapp-webhook/essai_bot.ts).
// node scripts/test-essai-bot.mjs   (Node 23.6 ou plus : les types TypeScript sont enlevés tout seuls)
import assert from "node:assert/strict";
import { finished, handle, plan, stopWord, trigger } from "../supabase/functions/gm-whatsapp-webhook/essai_bot.ts";

let n = 0;
const MALI = "22370000001", CI = "2250700000001";

/** Vérifie les limites de WhatsApp sur chaque message envoyé. */
function limits(outs) {
  for (const o of outs) {
    if (o.kind === "text") assert.ok(o.body.length <= 4096, "texte trop long");
    if (o.kind === "buttons") {
      assert.ok(o.body.length <= 1024, `corps trop long (${o.body.length})`);
      assert.ok(o.buttons.length >= 1 && o.buttons.length <= 3, "1 à 3 boutons");
      for (const b of o.buttons) assert.ok(b.title.length <= 20 && b.id.length <= 256, `bouton trop long : ${b.title}`);
      assert.equal(new Set(o.buttons.map((b) => b.title)).size, o.buttons.length, "boutons en double");
    }
    if (o.kind === "list") {
      assert.ok(o.body.length <= 1024, "corps de liste trop long");
      assert.ok(o.button.length <= 20, "texte du bouton de liste trop long");
      assert.ok(o.rows.length >= 1 && o.rows.length <= 10, `1 à 10 lignes (${o.rows.length})`);
      for (const r of o.rows) {
        assert.ok(r.title.length <= 24 && r.id.length <= 200, `ligne trop longue : ${r.title} (${r.title.length})`);
        assert.ok(!r.description || r.description.length <= 72, `description trop longue : ${r.description}`);
      }
      assert.equal(new Set(o.rows.map((r) => r.id)).size, o.rows.length, "lignes en double");
    }
  }
}

/** Une conversation : chaque élément est un texte, ou {id} (bouton/ligne), ou un message complet. */
function talk(phone, msgs, session = null) {
  let res = { session, send: [] };
  for (const x of msgs) {
    const m = typeof x === "string" ? { id: `m${++n}`, type: "text", text: x }
      : x.id && !x.type ? { id: `m${++n}`, type: "interactive", replyId: x.id } : { id: `m${++n}`, ...x };
    res = handle(res.session, m, phone);
    limits(res.send);
  }
  return res;
}
const last = (r) => r.send[r.send.length - 1];
const bodyOf = (o) => o?.body ?? "";
const idOf = (o, title) => (o.kind === "buttons" ? o.buttons : o.rows).find((b) => b.title === title)?.id;

// ── Mot de départ ──
assert.equal(trigger("ESSAI"), "fr");
assert.equal(trigger(" Essai gratuit ! "), "fr");
assert.equal(trigger("Je veux essayer"), "fr");
assert.equal(trigger("TRIAL"), "en");
assert.equal(trigger("free trial"), "en");
assert.equal(trigger("bonjour, essai ?"), null, "le message entier doit être le mot");
assert.equal(trigger("Je veux me connecter à GestiMarket"), null);
assert.deepEqual(talk(MALI, ["Bonjour"]), { session: null, send: [] }, "pas de conversation : le robot se tait");
assert.deepEqual(talk(MALI, [{ id: "type:1" }]), { session: null, send: [] });

// ── STOP et RAPPELS hors du robot ──
assert.deepEqual(["STOP", " stop. ", "Rappels", "rappel"].map(stopWord), [true, true, false, false]);
assert.deepEqual(["ne stop pas", "annuler", "Bonjour", "", undefined].map(stopWord), [null, null, null, null, null]);

// ── Parcours complet en français (Mali, restaurant) ──
let r = talk(MALI, ["ESSAI"]);
assert.equal(r.send.length, 2);
assert.match(bodyOf(r.send[0]), /essai gratuit de 14 jours/);
assert.match(bodyOf(last(r)), /^\(1\/16\) Votre nom/);
r = talk(MALI, ["Awa Traoré", "Chez Awa", "Bamako, Kalaban Coura"], r.session);
assert.equal(r.session.answers.ville, "Bamako");
assert.equal(r.session.answers.quartier, "Kalaban Coura");
assert.equal(last(r).kind, "list");
assert.equal(last(r).rows.length, 10);
r = talk(MALI, [{ id: idOf(last(r), "Restaurant, bar, maquis") }], r.session);
assert.match(bodyOf(last(r)), /Type de service/);
assert.equal(last(r).kind, "buttons");
r = talk(MALI, [{ id: "resto_service:2" }, "10 à 30", "3"], r.session); // titre tapé, puis numéro du choix
assert.equal(r.session.answers.resto_tables, "10 à 30");
assert.equal(r.session.answers.resto_livraison, "Non");
assert.match(bodyOf(last(r)), /articles/);
r = talk(MALI, ["250"], r.session); // nombre tapé → tranche
assert.equal(r.session.answers.articles, "100 à 500");
r = talk(MALI, [{ id: "appareils:3" }, { id: "internet:0" }, "3"], r.session);
assert.equal(r.session.answers.appareils, "Ordinateur et téléphone");
assert.equal(r.session.answers.vendeurs, "2 ou 3", "3 personnes → « 2 ou 3 »");
// Mauvaise réponse : message et même question.
r = talk(MALI, ["n'importe quoi"], r.session);
assert.match(bodyOf(r.send[0]), /pas compris/);
assert.match(bodyOf(last(r)), /paient/);
// Note vocale : message poli ; réaction : rien.
r = talk(MALI, [{ type: "audio" }], r.session);
assert.match(bodyOf(r.send[0]), /messages écrits/);
const avant = r.session;
r = talk(MALI, [{ type: "reaction" }], r.session);
assert.deepEqual(r.send, []);
assert.deepEqual(r.session, avant);
r = talk(MALI, [{ id: "paiements:1" }, { id: "credit:1" }, { id: "besoin:3" }, { id: "demarrage:1" }], r.session);
assert.match(bodyOf(last(r)), /e-mail/);
r = talk(MALI, ["awa@"], r.session);
assert.match(bodyOf(r.send[0]), /incomplète/);
r = talk(MALI, ["Awa@Exemple.com"], r.session);
assert.equal(r.session.answers.email, "awa@exemple.com");
assert.equal(r.session.step, "recap");
assert.match(bodyOf(r.send[0]), /Ville : Bamako, Kalaban Coura/);
assert.match(bodyOf(r.send[0]), /Commerce : Restaurant, bar, maquis/);
assert.match(bodyOf(last(r)), /conditions-essai/);
assert.deepEqual(last(r).buttons.map((b) => b.title), ["J'accepte", "Corriger", "Plus tard"]);

// RETOUR au résumé : la dernière réponse (e-mail) est reposée.
let back = talk(MALI, ["RETOUR"], r.session);
assert.equal(back.session.answers.email, undefined);
assert.match(bodyOf(last(back)), /e-mail/);

// Corriger le type de commerce : les questions du restaurant sont enlevées, celles de la pharmacie posées.
let fix = talk(MALI, [{ id: "recap:fix" }], r.session);
assert.equal(last(fix).kind, "list");
assert.ok(last(fix).rows.length <= 10);
fix = talk(MALI, [{ id: "fix:type" }], fix.session);
fix = talk(MALI, [{ id: idOf(last(fix), "Pharmacie, vétérinaire") }], fix.session);
assert.equal(fix.session.answers.resto_service, undefined);
assert.match(bodyOf(last(fix)), /lots/);
fix = talk(MALI, [{ id: "pha_lots:2" }, "oui", "Non"], fix.session);
assert.equal(fix.session.step, "recap", "les autres réponses sont gardées : retour au résumé");
assert.equal(fix.session.answers.pha_lots, "Je voudrais");
assert.equal(fix.session.answers.articles, "100 à 500");
// RETOUR dans la liste « Corriger » : retour au résumé.
let fb = talk(MALI, [{ id: "recap:fix" }, "retour"], fix.session);
assert.equal(fb.session.step, "recap");

// Plus tard, puis ESSAI : reprendre.
let later = talk(MALI, [{ id: "recap:later" }], fix.session);
assert.match(bodyOf(last(later)), /7 jours/);
later = talk(MALI, ["essai"], later.session);
assert.equal(later.session.step, "reprise");
later = talk(MALI, [{ id: "reprise:go" }], later.session);
assert.equal(later.session.step, "recap");

// J'accepte : la demande.
const done = talk(MALI, [{ id: "recap:ok" }], fix.session);
assert.deepEqual(done.send, []);
const d = done.finish;
assert.equal(d.nom, "Awa Traoré");
assert.equal(d.boutique, "Chez Awa");
assert.equal(d.pays, "Mali");
assert.equal(d.ville, "Bamako");
assert.equal(d.quartier, "Kalaban Coura");
assert.equal(d.email, "awa@exemple.com");
assert.deepEqual(d.types, ["Pharmacie / agro-vétérinaire"]);
assert.equal(d.demarrage, "Eden Dev m'aide par WhatsApp ou appel vidéo");
assert.equal(d.langue, "fr");
const titres = d.fiche.map((s) => s.titre);
assert.deepEqual(titres, ["Vous", "Votre boutique", "Pharmacie, parapharmacie, agro-vétérinaire", "Votre fonctionnement", "Votre essai"]);
const ligne = (q) => d.fiche.flatMap((s) => s.lignes).find((l) => l.q === q)?.r;
assert.equal(ligne("Personnes qui utiliseront le logiciel"), "2 ou 3");
assert.equal(ligne("Comment vos clients paient-ils ?"), "Espèces et Orange Money");
assert.equal(ligne("Demande faite"), "Par WhatsApp");
assert.ok(!d.fiche.flatMap((s) => s.lignes).some((l) => !l.r), "pas de ligne vide");
assert.ok(JSON.stringify(d).length < 30000);

// Messages de fin.
assert.match(finished("fr", { numero: "ESS-2026-0007" })[0].body, /ESS-2026-0007/);
assert.match(finished("en", { error: "limite" })[0].body, /several requests/);
assert.match(finished("fr", { error: "panne" })[0].body, /J'accepte/);

// STOP : tout est effacé.
const stop = talk(MALI, ["stop"], r.session);
assert.equal(stop.session, null);
assert.match(bodyOf(stop.send[0]), /effacées/);

// RETOUR à la première question.
const first = talk(MALI, ["ESSAI", "Retour"]);
assert.match(bodyOf(first.send[0]), /première question/);

// ESSAI pendant une conversation, puis Recommencer.
let again = talk(MALI, ["ESSAI", "Moussa"]);
again = talk(MALI, ["ESSAI", { id: "reprise:new" }], again.session);
assert.deepEqual(again.session.answers, {});

// TRIAL juste après ESSAI : passage en anglais.
const sw = talk(MALI, ["ESSAI", "TRIAL"]);
assert.equal(sw.session.lang, "en");
assert.match(bodyOf(last(sw)), /Your full name/);

// ── Parcours en anglais hors du Mali : le pays est demandé ──
assert.equal(plan({}, CI).length, plan({}, MALI).length + 1);
let en = talk(CI, ["TRIAL", "John Doe", "Doe Shop", "Côte d'Ivoire", "Abidjan"]);
assert.equal(en.session.answers.pays, "Côte d'Ivoire");
assert.equal(en.session.answers.quartier, "");
en = talk(CI, [{ id: "type:8" }, "yes", "Non", { id: "lib_services:1" }], en.session); // librairie
assert.equal(en.session.answers.lib_rentree, "Oui", "la fiche garde le français");
en = talk(CI, ["Under 100", { id: "appareils:6" }, "No", "1", { id: "paiements:0" }, "Never", { id: "besoin:8" }, { id: "demarrage:2" }, "no"], en.session);
assert.equal(en.session.step, "recap");
assert.equal(en.session.answers.email, "");
assert.match(bodyOf(en.send[0]), /E-mail : none/);
assert.match(bodyOf(en.send[0]), /Devices : Nothing yet/);
let enFix = talk(CI, [{ id: "recap:fix" }], en.session);
assert.ok(enFix.send[0].rows.some((x) => x.title === "Country and city"));
enFix = talk(CI, [{ id: "fix:ville" }], enFix.session);
assert.match(bodyOf(last(enFix)), /Which country/);
const enDone = talk(CI, [{ id: "recap:ok" }], en.session).finish;
assert.equal(enDone.langue, "en");
assert.equal(enDone.pays, "Côte d'Ivoire");
assert.equal(enDone.email, "");
assert.deepEqual(enDone.types, ["Librairie / papeterie / imprimerie"]);

// Chaque type de commerce a ses questions, et chaque question ses limites.
for (let k = 0; k < 10; k++) {
  let s = talk(MALI, ["ESSAI", "Test Nom", "Boutique", "Bamako", { id: `type:${k}` }]);
  let guard = 0;
  while (s.session.step !== "recap" && guard++ < 30) {
    const o = last(s);
    s = talk(MALI, [o.kind === "text" ? (s.session.step === "email" ? "non" : "Une réponse") : { id: (o.buttons ?? o.rows)[0].id }], s.session);
  }
  assert.equal(s.session.step, "recap", `type ${k} : arrive au résumé`);
  const f = talk(MALI, [{ id: "recap:ok" }], s.session).finish;
  assert.ok(f.fiche.length >= 4, `type ${k} : fiche`);
  assert.equal(s.session.total, 16, `type ${k} : 16 questions au Mali`);
}

console.log("essai_bot : tous les tests passent");
