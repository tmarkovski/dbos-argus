<script lang="ts">
  // Runs used to live here.
  import { page } from "$app/state";
  import Redirect from "$lib/components/Redirect.svelte";
  import { runHref } from "$lib/links";
  import { routeUrl } from "$lib/route-url";

  const view = $derived(routeUrl(page.url).searchParams.get("view") === "graph" ? "graph" : null);
</script>

<Redirect to={runHref(page.params.id ?? "", view)} />
