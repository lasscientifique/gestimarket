# Installer GestiMarket

## Sur un PC Windows

1. Téléchargez **GestiMarket_x.y.z_x64-setup.exe** : par le lien qu'Eden Dev vous envoie sur WhatsApp ou par e-mail (page « Préparé par Eden Dev pour votre boutique »), sur **gestimarket.shop/telecharger**, ou sur la page des versions.
2. Double-cliquez dessus. Si Windows affiche « Windows a protégé votre ordinateur », cliquez sur **Informations complémentaires**, puis **Exécuter quand même**.
3. GestiMarket s'installe pour l'utilisateur du PC, sans droits d'administrateur, et s'ouvre.

**Version portable** : le fichier **GestiMarket_x.y.z_portable_windows.zip** contient `gestimarket.exe`, qui se lance sans installation (clé USB, PC sans droits).

**Mise à jour** (depuis la 0.28) : quand une nouvelle version sort, l'administrateur voit un bandeau « GestiMarket x.y.z est disponible ». **Voir la mise à jour** ouvre Paramètres → **Mise à jour**, qui montre la version installée, la nouvelle version et ses **nouveautés**. **Mettre à jour maintenant** fait une sauvegarde, télécharge la nouvelle version, vérifie qu'elle vient bien d'Eden Dev (signature), l'installe sans question et redémarre GestiMarket. Les données sont gardées. Chaque PC se met à jour depuis sa propre fenêtre ; sur le PC serveur, la page liste les appareils restés sur une version plus ancienne. Avant la 0.28, ou sans Internet : installez simplement la nouvelle version par-dessus.

## Sur un téléphone, une tablette ou une TV Android

**Le plus simple : le QR code de la boutique** (depuis la 0.37). Sur le PC, ouvrez Paramètres → **Mise à jour** → carte **Application Android** (administrateur ou gérant) :

1. Scannez le **QR code** avec l'appareil photo du téléphone, puis touchez le lien : le téléchargement commence.
2. Ouvrez le fichier téléchargé. Si Android le demande, autorisez **Installer des applis inconnues** pour Chrome (ou WhatsApp), puis touchez **Installer**.
3. Ouvrez GestiMarket, puis scannez le QR code de la boutique (Paramètres → Réseau & mobile) pour relier le téléphone.

**Sans données mobiles** : sur le serveur de la boutique, touchez **Préparer pour le Wi-Fi**. Il télécharge l'application une fois (environ 60 Mo), vérifie qu'elle vient bien d'Eden Dev (signature), puis le QR code mène à l'application **sur le Wi-Fi de la boutique** : chaque téléphone l'installe sans consommer ses données. Ensuite, chaque nouvelle version est préparée toute seule après la mise à jour du serveur. Un téléphone hors du Wi-Fi utilise le QR code Internet. **Envoyer le lien par WhatsApp** envoie l'adresse Internet de l'application à un employé.

**Autre façon** :

1. Copiez le fichier **GestiMarket_x.y.z_android.apk** sur l'appareil (câble, WhatsApp, clé USB pour une TV).
2. Ouvrez-le. Android demande d'**autoriser l'installation d'applications de cette source** : acceptez pour le gestionnaire de fichiers ou WhatsApp.
3. Touchez **Installer**, puis **Ouvrir**.

Sur une TV Android, GestiMarket apparaît ensuite sur l'écran d'accueil de la TV.

## Sur un iPhone ou un iPad

Il n'y a pas encore d'application iPhone. L'iPhone se relie au serveur de la boutique avec **Safari** :

1. Sur le serveur de la boutique (PC ou téléphone), ouvrez **Poste & réseau** : un QR code s'affiche.
2. Sur l'iPhone, scannez ce QR code avec l'**appareil photo** : GestiMarket s'ouvre dans Safari.
3. Touchez le bouton **Partager**, puis **Sur l'écran d'accueil** : une icône GestiMarket est créée.

## Ancien téléphone ou boîtier TV

GestiMarket marche avec Android 7 et plus récent, si le moteur web du téléphone est à jour. Si l'écran « GestiMarket n'arrive pas à démarrer » s'affiche, ouvrez le **Play Store** et mettez à jour **Android System WebView** et **Google Chrome**, puis relancez GestiMarket.
