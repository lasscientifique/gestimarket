// Corps envoyé à Meta pour un message d'Eden Dev : texte simple (le client a écrit dans les 24 heures) ou modèle approuvé.
// Sans dépendance à Deno : testé par scripts/test-wa-modeles.mjs.
export type Notice = { id: string; phone: string; body: string; template?: string; lang?: string; params?: string[] };

export function textMessage(body: string) {
  return { type: "text", text: { preview_url: false, body } };
}

export function templateMessage(n: Notice) {
  const params = n.params ?? [];
  return {
    type: "template",
    template: {
      name: n.template,
      language: { code: n.lang || "fr" },
      ...(params.length ? { components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] } : {}),
    },
  };
}

export const messageOf = (n: Notice) => (n.template ? templateMessage(n) : textMessage(n.body));
