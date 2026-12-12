export default {
    type: 'RECORDER',
    color: '#b55b55',
    label: 'Audio recorder',
    acceptsMidi: false,
    hasInput: true,
    hasOutput: true,
    params: [
        { id: 'armed', controllerGroup: 0, label: 'Arm', min: 0, max: 1, default: 0, step: 1, options: ['Off', 'On'], dsp: false },
        { id: 'lane', controllerGroup: 2, label: 'Record to lane', min: 1, max: 256, default: 1, step: 1, wheelStep: 1, wheelSingleStep: true, dsp: false },
        { id: 'channels', controllerGroup: 11, label: 'Channels', min: 0, max: 1, default: 1, step: 1, options: ['Mono', 'Stereo'], dsp: false },
    ],
    create(_ctx, _def, host) {
        const node = host.dsp.create('bus');
        return { node, input: node, setParam() {}, destroy: () => node.destroy() };
    },
};
