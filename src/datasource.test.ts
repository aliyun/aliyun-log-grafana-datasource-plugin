import { replaceFormat, replaceQueryParameters } from './datasource';
import { getTemplateSrv } from '@grafana/runtime';

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getTemplateSrv: jest.fn(),
}));

function makeSceneNode(vars: Record<string, any>, parent?: any) {
  return {
    parent,
    state: {
      $variables: {
        getByName: (name: string) => (vars[name] ? { state: vars[name] } : undefined),
      },
    },
  };
}

describe('variable formatting compatibility', () => {
  let getVariables: jest.Mock;
  let replace: jest.Mock;

  beforeEach(() => {
    getVariables = jest.fn().mockReturnValue([]);
    replace = jest.fn();
    (getTemplateSrv as jest.Mock).mockReturnValue({
      getVariables,
      replace,
    });
  });

  describe('legacy mode (full variable model)', () => {
    it('formats field_search multi-select when name equals label', () => {
      const result = replaceFormat(['Windows', 'Mac'], {
        name: 'Source',
        label: 'Source',
        description: '',
        multi: true,
        includeAll: true,
      });
      expect(result).toBe('"Source":"Windows" OR "Source":"Mac"');
      expect(getVariables).not.toHaveBeenCalled();
    });

    it('formats field_search multi-select when description contains field_search', () => {
      const result = replaceFormat(['3'], {
        name: 'roombox_role',
        label: '角色',
        description: 'field_search',
        multi: true,
        includeAll: true,
      });
      expect(result).toBe('"roombox_role":"3"');
      expect(getVariables).not.toHaveBeenCalled();
    });

    it('joins normal multi-select values without field prefix', () => {
      const result = replaceFormat(['a', 'b'], {
        name: 'plain_var',
        label: 'Plain Label',
        description: '',
        multi: true,
        includeAll: true,
      });
      expect(result).toBe('a OR b');
    });

    it('keeps single-select string value unprefixed when multi is false', () => {
      expect(
        replaceFormat('Windows', {
          name: 'Source',
          label: 'Source',
          description: '',
          multi: false,
          includeAll: false,
        })
      ).toBe('Windows');

      expect(
        replaceFormat('Windows', {
          name: 'Source',
          label: 'Source',
          description: '',
          multi: false,
          includeAll: true,
        })
      ).toBe('Windows');
    });

    it('uses fast path for legacy variable with unset label', () => {
      const result = replaceFormat(['3'], {
        name: 'roombox_role',
        label: undefined,
        description: 'field_search',
        current: { value: ['3'] },
        multi: true,
        includeAll: true,
      });
      expect(result).toBe('"roombox_role":"3"');
      expect(getVariables).not.toHaveBeenCalled();
    });
  });

  describe('Scenes mode via scopedVars.__sceneObject', () => {
    const rootVars: Record<string, any> = {
      Source: {
        name: 'Source',
        label: 'Source',
        description: 'field_search',
        isMulti: true,
        includeAll: true,
        allValue: '*',
      },
      roombox_sid: {
        name: 'roombox_sid',
        label: '主机构id',
        description: 'field_search',
        isMulti: true,
        includeAll: true,
        allValue: '*',
      },
      roombox_role: {
        name: 'roombox_role',
        label: '角色',
        description: 'field_search',
        isMulti: true,
        includeAll: true,
        allValue: '*',
      },
      event_id: {
        name: 'event_id',
        label: '事件Id',
        description: 'field_search',
        isMulti: true,
        includeAll: false,
        allValue: '*',
      },
      plain_var: {
        name: 'plain_var',
        label: 'Plain Label',
        description: '',
        isMulti: true,
        includeAll: true,
        allValue: '*',
      },
      single_var: {
        name: 'single_var',
        label: 'single_var',
        description: '',
        isMulti: false,
        includeAll: false,
      },
    };

    const makeOptions = (sceneNode: any) => ({
      scopedVars: {
        __sceneObject: {
          text: '',
          value: { valueOf: () => sceneNode },
        },
      },
    });

    it('resolves label and description from scene graph for panel-16 query', () => {
      const rootNode = makeSceneNode(rootVars);
      const values: Record<string, any> = {
        Source: ['Windows', 'Mac'],
        roombox_sid: '*',
        roombox_role: '3',
        event_id: ['BC3005'],
      };
      replace.mockImplementation((query: string, _scopedVars: any, format: any) =>
        query.replace(/\$\{(\w+)\}/g, (_m, name) =>
          format(values[name], {
            name,
            type: name === 'event_id' ? 'query' : 'custom',
            multi: rootVars[name].isMulti,
            includeAll: rootVars[name].includeAll,
          })
        )
      );

      const query =
        '( ${Source} ) and ( ${roombox_sid} ) and (${roombox_role}) and ( ${event_id} ) and  event_param.click : *  | select count(1) as pv from log';
      const opts = makeOptions(rootNode);
      const result = replaceQueryParameters(query, { scopedVars: opts.scopedVars } as any);
      expect(result).toBe(
        '( "Source":"Windows" OR "Source":"Mac" ) and ( * ) and ("roombox_role":"3") and ( "event_id":"BC3005" ) and  event_param.click : *  | select count(1) as pv from log'
      );
      expect(getVariables).not.toHaveBeenCalled();
    });

    it('formats multi-select single-element array and string from scene node', () => {
      const rootNode = makeSceneNode(rootVars);
      const scopedVars = makeOptions(rootNode).scopedVars;
      const captured: Record<string, any> = {};
      replace.mockImplementation((_q: string, _s: any, format: any) => {
        captured.arr = format(['3'], { name: 'roombox_role', type: 'custom', multi: true, includeAll: true });
        captured.str = format('3', { name: 'roombox_role', type: 'custom', multi: true, includeAll: true });
        captured.all = format('*', { name: 'roombox_role', type: 'custom', multi: true, includeAll: true });
        captured.plain = format(['a', 'b'], { name: 'plain_var', type: 'custom', multi: true, includeAll: true });
        captured.single = format('x', { name: 'single_var', type: 'custom', multi: false, includeAll: false });
        return '';
      });

      replaceQueryParameters('placeholder', { scopedVars } as any);
      expect(captured.arr).toBe('"roombox_role":"3"');
      expect(captured.str).toBe('"roombox_role":"3"');
      expect(captured.all).toBe('*');
      expect(captured.plain).toBe('a OR b');
      expect(captured.single).toBe('x');
    });

    it('formats single-string value matching stale allValue when includeAll is false', () => {
      const rootNode = makeSceneNode(rootVars);
      const scopedVars = makeOptions(rootNode).scopedVars;
      replace.mockImplementation((_q: string, _s: any, format: any) =>
        format('*', { name: 'event_id', type: 'query', multi: true, includeAll: false })
      );

      expect(replaceQueryParameters('${event_id}', { scopedVars } as any)).toBe('"event_id":"*"');
      expect(getVariables).not.toHaveBeenCalled();
    });

    it('skips LocalValueVariable repeat proxies (type system) to resolve ancestor metadata', () => {
      const rootNode = makeSceneNode(rootVars);
      const repeatedNode = makeSceneNode(
        {
          Source: {
            type: 'system',
            name: 'Source',
            isMulti: true,
            includeAll: true,
          },
        },
        rootNode
      );
      const scopedVars = makeOptions(repeatedNode).scopedVars;
      replace.mockImplementation((_q: string, _s: any, format: any) =>
        format('Windows', { name: 'Source', type: 'system', multi: true, includeAll: true })
      );

      expect(replaceQueryParameters('${Source}', { scopedVars } as any)).toBe('"Source":"Windows"');
      expect(getVariables).not.toHaveBeenCalled();
    });

    it('prefers section-scoped child variable over parent variable', () => {
      const rootNode = makeSceneNode({
        env: {
          name: 'env',
          label: 'Environment',
          description: '',
          isMulti: true,
          includeAll: true,
        },
      });
      const childNode = makeSceneNode(
        {
          env: {
            name: 'env',
            label: 'env',
            description: 'field_search',
            isMulti: true,
            includeAll: true,
          },
        },
        rootNode
      );
      const scopedVars = makeOptions(childNode).scopedVars;
      replace.mockImplementation((_q: string, _s: any, format: any) =>
        format(['prod', 'staging'], { name: 'env', type: 'custom', multi: true, includeAll: true })
      );

      expect(replaceQueryParameters('${env}', { scopedVars } as any)).toBe('"env":"prod" OR "env":"staging"');
    });

    it.each([
      { label: 'Environment', description: '' },
      { label: undefined, description: undefined },
    ])(
      'keeps plain section-scoped child variable unprefixed when shadowing root field_search (%j)',
      (childMeta) => {
        const rootNode = makeSceneNode({
          env: {
            type: 'custom',
            name: 'env',
            label: 'env',
            description: 'field_search',
            isMulti: true,
            includeAll: true,
          },
        });
        const childNode = makeSceneNode(
          {
            env: {
              type: 'custom',
              name: 'env',
              ...childMeta,
              isMulti: true,
              includeAll: true,
            },
          },
          rootNode
        );
        const scopedVars = makeOptions(childNode).scopedVars;
        replace.mockImplementation((_q: string, _s: any, format: any) =>
          format(['prod', 'staging'], { name: 'env', type: 'custom', multi: true, includeAll: true })
        );

        expect(replaceQueryParameters('${env}', { scopedVars } as any)).toBe('prod OR staging');
        expect(getVariables).not.toHaveBeenCalled();
      }
    );
  });

  describe('Scenes mode via getTemplateSrv().getVariables() fallback', () => {
    beforeEach(() => {
      getVariables.mockReturnValue([
        { name: 'Source', label: 'Source', description: 'field_search', multi: true, includeAll: true, allValue: '*' },
        {
          name: 'roombox_role',
          label: '角色',
          description: 'field_search',
          multi: true,
          includeAll: true,
          allValue: '*',
        },
        {
          name: 'event_id',
          label: '事件Id',
          description: 'field_search',
          multi: true,
          includeAll: false,
          allValue: '*',
        },
      ]);
    });

    it('recovers metadata when replaceFormat is called without scopedVars (e.g. goto SLS)', () => {
      expect(replaceFormat(['Windows', 'Mac'], { name: 'Source', type: 'custom', multi: true, includeAll: true })).toBe(
        '"Source":"Windows" OR "Source":"Mac"'
      );
      expect(replaceFormat(['3'], { name: 'roombox_role', type: 'custom', multi: true, includeAll: true })).toBe(
        '"roombox_role":"3"'
      );
      expect(replaceFormat(['BC3005'], { name: 'event_id', type: 'query', multi: true, includeAll: false })).toBe(
        '"event_id":"BC3005"'
      );
    });
  });

  describe('defensive handling', () => {
    it('handles null/undefined variable, null value, and throwing getTemplateSrv', () => {
      expect(replaceFormat('Windows', undefined)).toBe('Windows');
      expect(replaceFormat('Windows', null)).toBe('Windows');
      expect(replaceFormat(null, { name: 'Source', multi: true, includeAll: true })).toBeNull();
      (getTemplateSrv as jest.Mock).mockImplementation(() => {
        throw new Error('template srv unavailable');
      });
      expect(replaceFormat(['Windows', 'Mac'], { name: 'Source', multi: true, includeAll: true })).toBe(
        'Windows OR Mac'
      );
    });

    it('falls back to getTemplateSrv().getVariables() when scene traversal throws', () => {
      getVariables.mockReturnValue([
        { name: 'Source', label: 'Source', description: 'field_search', multi: true, includeAll: true, allValue: '*' },
      ]);
      replace.mockImplementation((_q: string, _s: any, format: any) =>
        format(['Windows', 'Mac'], { name: 'Source', type: 'custom', multi: true, includeAll: true })
      );

      const throwingValueOf = {
        __sceneObject: {
          text: '',
          value: {
            valueOf: () => {
              throw new Error('scene unwrap failed');
            },
          },
        },
      };
      expect(replaceQueryParameters('${Source}', { scopedVars: throwingValueOf } as any)).toBe(
        '"Source":"Windows" OR "Source":"Mac"'
      );

      const throwingGetByName = {
        __sceneObject: {
          text: '',
          value: {
            valueOf: () => ({
              state: {
                $variables: {
                  getByName: () => {
                    throw new Error('scene lookup failed');
                  },
                },
              },
            }),
          },
        },
      };
      expect(replaceQueryParameters('${Source}', { scopedVars: throwingGetByName } as any)).toBe(
        '"Source":"Windows" OR "Source":"Mac"'
      );
      expect(getVariables).toHaveBeenCalledTimes(2);
    });
  });
});
