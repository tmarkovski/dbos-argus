<script lang="ts">
  import Redirect from "$lib/components/Redirect.svelte";
  import { queuesHref } from "$lib/links";
</script>

<Redirect to={queuesHref()} />
