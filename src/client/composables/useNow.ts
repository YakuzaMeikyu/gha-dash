import { onBeforeUnmount, ref } from "vue";

const now = ref(Date.now());
let refCount = 0;
let timer: ReturnType<typeof setInterval> | null = null;

export function useNow() {
  refCount++;
  if (timer === null) {
    timer = setInterval(() => {
      now.value = Date.now();
    }, 1000);
  }

  onBeforeUnmount(() => {
    refCount--;
    if (refCount === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  });

  return now;
}
