import { ThreeDots } from "./ThreeDots";

export const AppLoading = () => (
  <div
    data-ds
    className="relative h-dvh w-screen bg-page [&>:first-child]:absolute [&>:first-child]:bottom-4 [&>:first-child]:left-8"
  >
    <ThreeDots />
  </div>
);
