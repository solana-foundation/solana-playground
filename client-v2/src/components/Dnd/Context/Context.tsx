import type { DndContextProps, DragOverlayProps } from "@dnd-kit/core";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { FC, JSX } from "react";
import ReactDOM from "react-dom";

interface ContextProps extends DndContextProps {
  dragOverlay?: DragOverlayProps & {
    Element: JSX.Element | null;
    portalContainer?: Element | null;
  };
}

const Context: FC<React.PropsWithChildren<ContextProps>> = ({
  dragOverlay,
  children,
  ...props
}) => {
  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 8,
      },
    })
  );

  return (
    <DndContext sensors={sensors} {...props}>
      {children}

      {dragOverlay &&
        (dragOverlay.portalContainer ? (
          ReactDOM.createPortal(
            <DragOverlay {...dragOverlay}>{dragOverlay.Element}</DragOverlay>,
            dragOverlay.portalContainer
          )
        ) : (
          <DragOverlay {...dragOverlay}>{dragOverlay.Element}</DragOverlay>
        ))}
    </DndContext>
  );
};

export default Context;
