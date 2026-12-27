// Corps envoyé à Meta pour un message d'Eden Dev : texte simple (le client a écrit dans les 24 heures) ou modèle approuvé.
// Sans dépendance à Deno : testé par scripts/test-wa-modeles.mjs.
export type Notice = {
  id: string; phone: string; body: string; template?: string; lang?: string; params?: string[];
  kind?: string; // « questionnaire » sans modèle : c'est le robot de gm-whatsapp-webhook qui pose la question 1
  buttons?: string[]; // valeur rendue par chaque bouton du modèle
};

export function textMessage(body: string) {
  return { type: "text", text: { preview_url: false, body } };
}

export function templateMessage(n: Notice) {
  const params = n.params ?? [];
  const components = [
    ...(params.length ? [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] : []),
    ...(n.buttons ?? []).map((payload, i) => ({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload }] })),
  ];
  return {
    type: "template",
    template: {
      name: n.template,
      language: { code: n.lang || "fr" },
      ...(components.length ? { components } : {}),
    },
  };
}

export const messageOf = (n: Notice) => (n.template ? templateMessage(n) : textMessage(n.body));
