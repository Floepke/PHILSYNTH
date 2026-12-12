// Controller group 0 is the default; module params may set controllerGroup to 0..15.
export const CONTROLLER_COLORS = Object.freeze([
    { name: 'Slate', color: '#aab4c4' },
    { name: 'Cyan', color: '#40d4e4' },
    { name: 'Orange', color: '#f5a13b' },
    { name: 'Violet', color: '#aa22ff' },
    { name: 'Green', color: '#009911' },
    { name: 'Red', color: '#dd1155' },
    { name: 'Lime', color: '#11ff00' },
    { name: 'Blue', color: '#1177dd' },
    { name: 'Magenta', color: '#ff66ff' },
    { name: 'Yellow', color: '#ffee33' },
    { name: 'Ochre', color: '#997733' },
    { name: 'Pale Pink', color: '#ffddff' },
    { name: 'Apple', color: '#88cc55' },
    { name: 'Lavender', color: '#aa77bb' },
    { name: 'Teal', color: '#229999' },
    { name: 'Mint', color: '#99ffcc' },
]);

export const validControllerGroup = (group) => Number.isInteger(group) && group >= 0 && group < CONTROLLER_COLORS.length;
export const controllerColor = (group) => CONTROLLER_COLORS[validControllerGroup(group) ? group : 0].color;
