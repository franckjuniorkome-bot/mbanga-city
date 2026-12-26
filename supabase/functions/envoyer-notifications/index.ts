import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const respond = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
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

    if (!supabaseUrl || !anonKey || !serviceKey || !publicKey || !privateKey) {
      return respond({ error: "Configuration serveur incomplète." }, 500);
    }

    const authorization = req.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) {
      return respond({ error: "Connexion nécessaire." }, 401);
    }

    const token = authorization.slice("Bearer ".length);

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });

    const { data: userData, error: userError } =
      await userClient.auth.getUser(token);

    if (userError || !userData.user) {
      return respond({ error: "Utilisateur non authentifié." }, 401);
    }

    const { data: isAdmin, error: adminError } =
      await userClient.rpc("is_admin");

    if (adminError || isAdmin !== true) {
      return respond({ error: "Accès réservé à l'administrateur." }, 403);
    }

    const body = await req.json();
    const mode = String(body.mode || "");
    const titre = String(body.titre || "").trim();
    const contenu = String(body.contenu || "").trim();

    // Cette version est volontairement limitée au test personnel.
    // Aucun mode d'envoi général n'est accepté.
    if (mode !== "test") {
      return respond({
        error: "Mode non autorisé. Cette version accepte uniquement mode: test.",
      }, 400);
    }

    if (!titre || !contenu) {
      return respond({ error: "Titre et contenu obligatoires." }, 400);
    }

    const adminClient = createClient(supabaseUrl, serviceKey);

    webpush.setVapidDetails(
      supabaseUrl,
      publicKey,
      privateKey,
    );

    // Filtre essentiel : uniquement les abonnements du compte administrateur connecté.
    const { data: abonnements, error } = await adminClient
      .from("push_subscriptions")
      .select("id, user_id, endpoint, p256dh, auth")
      .eq("user_id", userData.user.id);

    if (error) {
      throw error;
    }

    let envoyees = 0;
    let echecs = 0;

    for (const abonnement of abonnements || []) {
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
        const code = (err as { statusCode?: number }).statusCode;

        if (code === 404 || code === 410) {
          await adminClient
            .from("push_subscriptions")
            .delete()
            .eq("id", abonnement.id)
            .eq("user_id", userData.user.id);
        }
      }
    }

    return respond({
      success: true,
      mode: "test",
      cible: "administrateur_connecté",
      abonnements: abonnements?.length || 0,
      envoyees,
      echecs,
      message: (abonnements?.length || 0) === 0
        ? "Aucun abonnement trouvé pour le compte administrateur connecté."
        : "Test terminé. Seuls les abonnements de l'administrateur connecté ont été ciblés.",
    });
  } catch (error) {
    return respond({
      error: error instanceof Error ? error.message : "Erreur interne.",
    }, 500);
  }
});
