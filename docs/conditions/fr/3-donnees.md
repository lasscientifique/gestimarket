# Données personnelles

Version 2026-12-16, complétée le 2026-12-21 et le 2026-12-22 (demandes d'essai sur le site ou par WhatsApp, point 2) · Éditeur : Eden Dev, Bamako (Mali) · WhatsApp +223 97 12 62 02 · edendev.gestimarket@gmail.com

## 1. Qui est responsable de quoi

- **La boutique** est responsable des données qu'elle enregistre dans GestiMarket : clients, dettes, ventes, personnel. Ces données restent sur ses appareils ; Eden Dev n'y a pas accès. Seule exception, choisie par le propriétaire : l'assistant IA (point 8).
- **Eden Dev** est responsable des seules données envoyées à ses services en ligne (point 2).

## 2. Données reçues par Eden Dev, et pourquoi

| Donnée | Pourquoi |
|---|---|
| E-mail et mot de passe du compte (le mot de passe est gardé chiffré par Supabase ; Eden Dev ne peut pas le lire) | Connexion, récupération du mot de passe |
| Boutique : nom, nom du propriétaire, téléphone, pays, ville, adresse, type de commerce | Licence, facturation, assistance |
| Identifiant de l'appareil (calculé, sans donnée personnelle), nom du PC, version de GestiMarket | Lier la licence à l'appareil, connaître la version installée |
| Paiements : formule, montant, moyen, référence de la transaction, numéro du payeur | Activer et suivre l'abonnement |
| Numéro WhatsApp du compte, s'il est choisi | Connexion, envoi des codes sur WhatsApp |
| Messages WhatsApp envoyés au numéro de GestiMarket : numéro et heure du dernier message, messages de GestiMarket non remis (jamais le texte des messages) | N'envoyer un code que si la personne a écrit dans les 24 heures, comme l'exige WhatsApp |
| Version des conditions acceptée à la création du compte | Preuve de l'acceptation |
| Adresse du poste serveur (si l'application mobile ou l'adresse Internet est activée) | Ouvrir la boutique à distance |
| Demande d'essai gratuit faite sur le site (gestimarket.shop/essai) ou par WhatsApp (mot ESSAI au +223 97 12 62 02) : nom, fonction, téléphones, e-mail, boutique, pays, ville, quartier, réponses au questionnaire sur la boutique, nom tapé ou donné pour accepter les conditions, versions acceptées et date, empreinte de l'adresse IP pour le site (jamais l'adresse elle-même) ; par WhatsApp, les réponses d'une demande pas encore finie, gardées le temps de la finir | Préparer et suivre l'essai, prouver l'accord aux conditions, limiter les envois abusifs |
| Rapports de panne : message d'erreur, écran, type d'appareil, version, sans aucune donnée commerciale (désactivable : Paramètres → Sécurité) | Corriger les erreurs |
| Journal du compte : inscription, connexions (date, adresse IP, type d'appareil, manière de se connecter), mots de passe et e-mails changés, codes demandés, mots de passe ou codes faux tapés dans GestiMarket (jamais le mot de passe ni le code eux-mêmes) | Sécurité du compte : repérer un piratage et prévenir la boutique, aider en cas de problème de connexion |
| Assistant IA, s'il est activé : heure de chaque question posée par l'assistant, pour le compte (jamais la question ni la réponse) | Limiter le nombre de questions (120 par heure) |
| Paiement direct (CinetPay) : montant, référence et état du paiement chez CinetPay (jamais le numéro de carte ni le code secret, saisis chez CinetPay) | Activer l'abonnement tout seul |

Eden Dev ne garde jamais les ventes, les produits, les stocks, les clients, les dettes ni les codes PIN. Si le propriétaire active l'assistant IA, les chiffres demandés passent par la passerelle d'Eden Dev sans y être gardés (point 8).

## 3. Où sont ces données

Chez Supabase, en Irlande (Union européenne). Le trafic de l'adresse Internet de la boutique passe par Cloudflare ; les vidéos d'aide et les mises à jour sont téléchargées depuis GitHub. Les codes envoyés sur WhatsApp passent par Meta (WhatsApp Business Platform). Le paiement direct passe par CinetPay. La passerelle de l'assistant IA (mcp.gestimarket.shop) passe par Cloudflare et Supabase. Ces prestataires appliquent leurs propres règles de sécurité.

## 4. Combien de temps

Les données du compte et des paiements sont gardées tant que le compte existe, puis pendant la durée exigée par la loi pour les pièces comptables. Les rapports de panne sont gardés 12 mois. L'heure des questions de l'assistant IA est effacée au bout d'une heure. Les traces des messages WhatsApp (heure du dernier message, messages non remis) sont effacées 30 jours après la dernière activité. Le journal du compte (connexions, adresses IP, appareils) est gardé 6 mois, puis effacé tout seul. Une demande d'essai est gardée 12 mois, puis effacée toute seule, sauf si l'essai aboutit à un abonnement : elle est alors gardée tant que la boutique est abonnée ; l'empreinte de l'adresse IP est effacée au bout de 7 jours. Les réponses d'une demande commencée sur WhatsApp mais pas finie sont effacées 7 jours après le dernier message, ou tout de suite si vous écrivez STOP.

## 5. Vos droits

Vous pouvez demander à voir, corriger ou supprimer les données de votre compte, par WhatsApp (+223 97 12 62 02) ou par e-mail (edendev.gestimarket@gmail.com). La suppression du compte met fin à la licence ; les données de la boutique restent sur vos appareils. Vous pouvez aussi saisir l'Autorité de protection des données à caractère personnel du Mali (APDP).

## 6. Les données de vos clients

Si vous enregistrez le nom, le téléphone ou les dettes de vos clients :

- informez-les de cet enregistrement et de son but (crédit, fidélité) ;
- n'enregistrez que le nécessaire ;
- corrigez ou retirez leurs données à leur demande (fiche du client, puis archiver).

## 7. Sécurité

- Codes PIN gardés sous forme chiffrée.
- Sauvegardes protégeables par un mot de passe.
- Adresse Internet de la boutique en HTTPS.
- Chaque action importante notée dans le journal d'activité.
- Connexions au compte surveillées : Eden Dev est alertée en cas d'essais répétés de mots de passe ou de codes, ou de changement d'e-mail suivi d'une connexion depuis un nouvel appareil, et peut vous prévenir.

Sur le réseau de la boutique, utilisez un Wi-Fi protégé par un mot de passe : les échanges entre les caisses et le serveur de la boutique n'y sont pas encore chiffrés.

## 8. Assistant IA

- **Désactivé au départ**, inclus dans les formules PRO et BUSINESS. Le propriétaire l'active dans GestiMarket (Paramètres → Réseau & mobile → Assistant IA) et choisit ce que l'assistant peut voir : ventes, stock et produits, clients, commandes, caisses.
- **Connexion** : l'assistant (Claude, ChatGPT…) demande l'accord sur gestimarket.shop/autoriser/, avec le compte GestiMarket de la boutique. Seul le compte propriétaire de la boutique est accepté.
- **Lecture seule** : l'assistant ne peut rien vendre, modifier ni effacer.
- **Chemin d'une question** : l'assistant → la passerelle d'Eden Dev (mcp.gestimarket.shop) → le poste serveur de la boutique, qui vérifie le compte, l'activation et les catégories avant de répondre. La passerelle ne garde ni les questions ni les réponses. Le poste serveur doit être allumé, avec l'accès depuis Internet en marche.
- **Clients** : leur nom et les montants seulement, jamais leur téléphone ni leur adresse.
- **Éditeur de l'assistant** : les chiffres demandés partent chez l'éditeur de l'assistant choisi (Anthropic pour Claude, OpenAI pour ChatGPT…), qui les traite selon ses propres règles. N'activez l'assistant que si vous les acceptez.
- **Trace** : chaque question est notée dans le journal d'activité de la boutique.
- **Couper l'accès** : décochez la case et enregistrez (effet immédiat), puis retirez le connecteur dans l'assistant.
