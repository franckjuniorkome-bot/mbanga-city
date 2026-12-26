
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Correspondance entre les catégories et les colonnes Supabase.
const categories: Record<string, string> = {
  signalements: "signalements",
  annonce: "annonce",
  evenement: "événement",
  mairie: "mairie",
  "sous-prefecture": "sous-préfecture",
  commerce: "commerce",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const respond = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
      },
    });

  try {
    if (req.method !== "POST") {
      return respond({ error: "Méthode non autorisée." }, 405);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
    const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");

    if (!supabaseUrl || !anonKey || !serviceKey ||
        !publicKey || !privateKey) {
      return respond({
        error: "Configuration serveur incomplète.",
      }, 500);
    }

    const authorization = req.headers.get("Authorization");

    if (!authorization?.startsWith("Bearer ")) {
      return respond({ error: "Connexion nécessaire." }, 401);
    }

    const token = authorization.slice("Bearer ".length);

    const userClient = createClient(supabaseUrl, anonKey, {
      global: {
        headers: { Authorization: `Bearer ${token}` },
      },
    });

    const { data: userData, error: userError } =
      await userClient.auth.getUser(token);

    if (userError || !userData.user) {
      return respond({
        error: "Utilisateur non authentifié.",
      }, 401);
    }

    // Vérification obligatoire des droits administrateur.
    const { data: isAdmin, error: adminError } =
      await userClient.rpc("is_admin");

    if (adminError || isAdmin !== true) {
      return respond({
        error: "Accès réservé à l'administrateur.",
      }, 403);
    }

    const body = await req.json();

    const mode = String(body.mode || "");
    const titre = String(body.titre || "").trim();
    const contenu = String(body.contenu || "").trim();
    const categorie = String(body.categorie || "");

    if (!titre || !contenu) {
      return respond({
        error: "Titre et contenu obligatoires.",
      }, 400);
    }

    if (titre.length > 120 || contenu.length > 2000) {
      return respond({
        error: "Le titre ou le contenu est trop long.",
      }, 400);
    }

    if (mode !== "test" && mode !== "diffusion") {
      return respond({
        error: "Mode non autorisé.",
      }, 400);
    }

    if (mode === "diffusion" && !categories[categorie]) {
      return respond({
        error: "Catégorie de notification invalide.",
      }, 400);
    }

    const adminClient = createClient(
      supabaseUrl,
      serviceKey,
    );

    webpush.setVapidDetails(
      supabaseUrl,
      publicKey,
      privateKey,
    );

    let userIds: string[] = [];

    // MODE TEST : uniquement l'administrateur connecté.
    if (mode === "test") {
      userIds = [userData.user.id];
    }

    // MODE DIFFUSION : uniquement les habitants
    // ayant activé la catégorie demandée.
    if (mode === "diffusion") {
      const colonne = categories[categorie];

      const { data: preferences, error: prefError } =
        await adminClient
          .from("preferences_notifications")
          .select("user_id")
          .eq(colonne, true);

      if (prefError) {
        throw prefError;
      }

      userIds = [
        ...new Set(
          (preferences || [])
            .map((p) => p.user_id)
            .filter(Boolean),
        ),
      ];
    }

    if (userIds.length === 0) {
      return respond({
        success: true,
        mode,
        abonnements: 0,
        envoyees: 0,
        echecs: 0,
        message: "Aucun habitant abonné à cette catégorie.",
      });
    }

    let abonnements: {
      id: string;
      user_id: string;
      endpoint: string;
      p256dh: string;
      auth: string;
    }[] = [];

    // Recherche des abonnements par groupes de 100 utilisateurs.
    for (let i = 0; i < userIds.length; i += 100) {
      const groupe = userIds.slice(i, i + 100);
      let debut = 0;
      const taillePage = 500;

      while (true) {
        const { data, error } = await adminClient
          .from("push_subscriptions")
          .select("id, user_id, endpoint, p256dh, auth")
          .in("user_id", groupe)
          .range(debut, debut + taillePage - 1);

        if (error) {
          throw error;
        }

        abonnements.push(...(data || []));

        if (!data || data.length < taillePage) {
          break;
        }

        debut += taillePage;
      }
    }

    let envoyees = 0;
    let echecs = 0;

    for (const abonnement of abonnements) {
      try {
        await webpush.sendNotification(
          {
            endpoint: abonnement.endpoint,
            keys: {
              p256dh: abonnement.p256dh,
              auth: abonnement.auth,
            },
          },
          JSON.stringify({
            titre,
            contenu,
            url: "/",
          }),
        );

        envoyees++;
      } catch (err) {
        echecs++;

        const code = (err as {
          statusCode?: number;
        }).statusCode;

        // Suppression des abonnements expirés.
        if (code === 404 || code === 410) {
          await adminClient
            .from("push_subscriptions")
            .delete()
            .eq("id", abonnement.id)
            .eq("user_id", abonnement.user_id);
        }
      }
    }

    return respond({
      success: true,
      mode,
      categorie: mode === "diffusion" ? categorie : null,
      utilisateurs_cibles: userIds.length,
      abonnements: abonnements.length,
      envoyees,
      echecs,
      message: mode === "test"
        ? "Test terminé. Seuls les abonnements de l'administrateur ont été ciblés."
        : "Diffusion terminée aux abonnés de cette catégorie.",
    });

  } catch (error) {
    return respond({
      error: error instanceof Error
        ? error.message
        : "Erreur interne.",
    }, 500);
  }
});
