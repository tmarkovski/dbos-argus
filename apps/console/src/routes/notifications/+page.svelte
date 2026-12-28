<script lang="ts">
  import Redirect from "$lib/components/Redirect.svelte";
  import { runsHref } from "$lib/links";
</script>

<Redirect to={runsHref({ show: "unread" })} />
