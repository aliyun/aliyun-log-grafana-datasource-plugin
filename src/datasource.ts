import {
  TraceLog,
  TraceKeyValuePair,
  TraceSpanRow,
  DataFrame,
  DataQueryRequest,
  DataQueryResponse,
  DataSourceInstanceSettings,
  FieldType,
  MutableDataFrame,
  Vector,
  MetricFindValue,
} from '@grafana/data';
import { defaultQuery, SLSDataSourceOptions, SLSQuery } from './types';
import { DataSourceWithBackend, getBackendSrv, getTemplateSrv } from '@grafana/runtime';
import _ from 'lodash';
import { map } from 'rxjs/operators';

export class SLSDataSource extends DataSourceWithBackend<SLSQuery, SLSDataSourceOptions> {
  constructor(instanceSettings: DataSourceInstanceSettings<SLSDataSourceOptions>) {
    super(instanceSettings);
  }

  query(options: DataQueryRequest<SLSQuery>) {
    // console.log("into query.")
    options.targets.forEach((q: SLSQuery) => {
      q.query = replaceQueryParameters(q, options);
      if(/__custom__@/.test(q?.logstore ?? '')){
        const currentLogstore: any = getTemplateSrv().getVariables().find((item) => item.name === q?.logstore?.split('@')[1]);
        const value = currentLogstore?.current?.value;
        q.logstore = value;
      }
    });
    if (options.targets[0].xcol === 'trace') {
      return super.query(options).pipe(map(responseToDataQueryResponse));
    }
    return super.query(options);
  }

  metricFindQuery(query: SLSQuery | string, options?: any): Promise<MetricFindValue[]> {
    const _defaultQuery = { ...defaultQuery, ...(typeof query === 'string' ? { query } : query)}
    const { type, logstore, queryType, legendFormat, step } = _defaultQuery;
    const data = {
      from: options.range.from.valueOf().toString(),
      to: options.range.to.valueOf().toString(),
      queries: [
        {
          // datasource: this.name,
          datasource: { type: this.type, uid: this.uid },
          datasourceId: this.id,
          query: replaceQueryParameters(_defaultQuery.query || '', options),
          type,
          logstore,
          queryType,
          legendFormat,
          step,
        },
      ],
    };

    return new Promise(async (resolve) => {
      let values: any[] = [];

      try {
        const response = await getBackendSrv().post('/api/ds/query', data);
        values = response.results.A.frames ?? []
      } catch (error) {
        console.log('error', error)
      }
      const res = mapToTextValueNew(values);
      resolve(res);
    });
  }
}

function valueToTag(key: any, value: any): TraceKeyValuePair {
  return {
    key,
    value,
  };
}

function transServiceTags(result: Map<string, Vector>, i: number): TraceKeyValuePair[] {
  const resource = JSON.parse(result.get('resource')?.get(i));
  const resourceArray = Array.from(Object.entries(resource), ([name, value]) => valueToTag(name, value));
  resourceArray.push(valueToTag('host', result.get('host')?.get(i)));
  return resourceArray;
}

function transTags(result: Map<string, Vector>, i: number): TraceKeyValuePair[] {
  const attribute = JSON.parse(result.get('attribute')?.get(i));
  const resourceArray = Array.from(Object.entries(attribute), ([name, value]) => valueToTag(name, value));
  resourceArray.push(valueToTag('statusCode', result.get('statusCode')?.get(i)));
  resourceArray.push(valueToTag('statusMessage', result.get('statusMessage')?.get(i)));
  return resourceArray;
}

function transLogs(result: Map<string, Vector>, i: number): TraceLog[] {
  let traceLogs: TraceLog[] = [];
  const slsLogs = JSON.parse(result.get('logs')?.get(i)) as Object[];
  for (const slsLog of slsLogs) {
    const logMap = new Map(Object.entries(slsLog));
    const attributeArray = Array.from(Object.entries(slsLog), ([name, value]) => valueToTag(name, value));
    let time = logMap.get('time');
    if (time !== undefined) {
      traceLogs.push({
        timestamp: Number(time) / 1000000,
        fields: attributeArray,
      });
    }
  }
  return traceLogs;
}

function transformSpan(df: DataFrame): TraceSpanRow[] {
  let traceSpanRows: TraceSpanRow[] = [];
  const fields = df.fields;
  const result = new Map(fields.map((key) => [key.name, key.values]));
  for (let i = 0; i < df.length; i++) {
    const tsd = {
      traceID: result.get('traceID')?.get(i),
      spanID: result.get('spanID')?.get(i),
      parentSpanID: result.get('parentSpanID')?.get(i),
      operationName: result.get('operationName')?.get(i),
      serviceName: result.get('serviceName')?.get(i),
      serviceTags: transServiceTags(result, i),
      startTime: result.get('startTime')?.get(i),
      duration: result.get('duration')?.get(i),
      tags: transTags(result, i),
      errorIconColor: result.get('statusCode')?.get(i) === 'ERROR' ? '#f00' : '',
      logs: transLogs(result, i),
    };
    traceSpanRows.push(tsd);
  }
  return traceSpanRows;
}

export function transformResponse(df: DataFrame): DataFrame {
  const spanRows = transformSpan(df);
  const frame = new MutableDataFrame({
    fields: [
      { name: 'traceID', type: FieldType.string },
      { name: 'spanID', type: FieldType.string },
      { name: 'parentSpanID', type: FieldType.string },
      { name: 'operationName', type: FieldType.string },
      { name: 'serviceName', type: FieldType.string },
      { name: 'serviceTags', type: FieldType.other },
      { name: 'startTime', type: FieldType.number },
      { name: 'duration', type: FieldType.number },
      { name: 'logs', type: FieldType.other },
      { name: 'tags', type: FieldType.other },
      { name: 'errorIconColor', type: FieldType.string },
    ],
    meta: {
      preferredVisualisationType: 'trace',
    },
  });

  for (const span of spanRows) {
    frame.add(span);
  }

  return frame;
}

function responseToDataQueryResponse(response: DataQueryResponse): DataQueryResponse {
  return {
    data: [transformResponse(response.data[0])],
  };
}

export function mapToTextValue(result: any) {
  if (Array.isArray(result) && result.length === 2) {
    return _.map(result[0], (d, i) => {
      return { text: d, value: result[1][i] };
    });
  }
  return _.map(result[0], (d, i) => {
    if (d && d.text && d.value) {
      return { text: d.text, value: d.value };
    } else if (_.isObject(d)) {
      return { text: d, value: i };
    }
    return { text: d, value: d };
  });
}

export function mapToTextValueNew(frames: any): MetricFindValue[] {

  if(!frames || !Array.isArray(frames) || frames?.length === 0 ) {
    return []
  }

  const TextValues: MetricFindValue[] = [];
  for(const frame of frames) {
    if(frame.data?.values?.length > 0) {
      const fieldsValues = frame.data.values
      // 如果只有两列 默认第一列为text
      if(fieldsValues.length === 2) {
        for(let i = 0; i < fieldsValues[0].length; i++) {
          TextValues.push({ text: fieldsValues[0][i], value: fieldsValues[1][i] });
        }
      } else {
        for(let rowIndx = 0; rowIndx < fieldsValues[0].length; rowIndx++) {

          // 保存之前的逻辑
          const columnBaseItem = fieldsValues[0][rowIndx] // 默认都是用第一项来处理
          if(columnBaseItem && columnBaseItem.text && columnBaseItem.value) {
            TextValues.push({ text: columnBaseItem.text, value: columnBaseItem.value });
          } else if (_.isObject(columnBaseItem)){
            TextValues.push({ text: safeJsonStringify(columnBaseItem), value: rowIndx });
          } else {
            // 把每一项的值拼接起来
            const resValue = fieldsValues.reduce((str: string, field: any[]) => str += field[rowIndx] + " " , '')
            TextValues.push({ text: resValue?.trim?.(), value: resValue?.trim?.() });
          }

        }
      }
    }
  }

  return TextValues
}

function safeJsonStringify(obj: any) {
  try {
    return JSON.stringify(obj);
  } catch (error) {
    return obj;
  }
}

function findVariableInScene(name: string, scopedVars?: any) {
  try {
    const sceneRef = scopedVars?.__sceneObject?.value;
    let current = typeof sceneRef?.valueOf === 'function' ? sceneRef.valueOf() : sceneRef;
    while (current) {
      const found = current?.state?.$variables?.getByName?.(name);
      // Skip repeat-proxy LocalValueVariable nodes (type === 'system'), which omit label/description/allValue.
      if (found?.state && found.state.type !== 'system') {
        return {
          name: found.state.name,
          label: found.state.label,
          description: found.state.description,
          multi: found.state.isMulti,
          includeAll: found.state.includeAll,
          allValue: found.state.allValue,
        };
      }
      current = current.parent;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function resolveVariableMeta(variable: any, scopedVars?: any) {
  if (!variable || typeof variable !== 'object') {
    return variable;
  }
  if (
    (variable.label !== undefined && variable.description !== undefined) ||
    (variable.description !== undefined && 'current' in variable)
  ) {
    return variable;
  }
  if (!variable.name) {
    return variable;
  }
  let matched: any = findVariableInScene(variable.name, scopedVars);
  if (!matched) {
    try {
      const variables = getTemplateSrv()?.getVariables?.();
      if (Array.isArray(variables)) {
        matched = variables.find((item: any) => item?.name === variable.name);
      }
    } catch {
      // ignore
    }
  }
  if (!matched) {
    return variable;
  }
  return {
    ...variable,
    label: variable.label !== undefined ? variable.label : matched.label,
    description: variable.description !== undefined ? variable.description : matched.description,
    multi: variable.multi !== undefined ? variable.multi : matched.multi,
    includeAll: variable.includeAll !== undefined ? variable.includeAll : matched.includeAll,
    allValue: variable.allValue !== undefined ? variable.allValue : matched.allValue,
  };
}

function formatVariableWithMeta(value: any, variable: any, scopedVars?: any) {
  const resolvedVar = resolveVariableMeta(variable, scopedVars);
  const isFieldSearch =
    Boolean(resolvedVar?.name) &&
    (resolvedVar.name === resolvedVar.label ||
      (typeof resolvedVar.description === 'string' && resolvedVar.description.indexOf('field_search') >= 0));

  if (Array.isArray(value) && (resolvedVar?.multi || resolvedVar?.includeAll)) {
    const a: string[] = [];
    value.forEach(function (v: string) {
      if (isFieldSearch) {
        a.push('"' + resolvedVar.name + '":"' + v + '"');
      } else {
        a.push(v);
      }
    });
    return a.join(' OR ');
  }
  if (typeof value === 'string' && value !== '' && resolvedVar?.multi && isFieldSearch) {
    if (resolvedVar.includeAll && resolvedVar.allValue && value === resolvedVar.allValue) {
      return value;
    }
    return '"' + resolvedVar.name + '":"' + value + '"';
  }
  if (_.isArray(value)) {
    return value.join(' OR ');
  }
  return value;
}

export function replaceFormat(value: any, variable: any) {
  return formatVariableWithMeta(value, variable);
}

export function replaceQueryParameters(q: SLSQuery | string, options: DataQueryRequest<SLSQuery>) {
  if (typeof q !== 'string' && q.hide) {
    return;
  }
  let varQuery;
  if (typeof q === 'string') {
    varQuery = q;
  } else {
    varQuery = q.query;
  }
  let query = getTemplateSrv().replace(varQuery, options?.scopedVars, (value: any, variable: any) =>
    formatVariableWithMeta(value, variable, options?.scopedVars)
  );

  const re = /\$([0-9]+)([dmhs])/g;
  const reArray = query.match(re);
  _(reArray).forEach(function (col) {
    const old = col;
    col = col.replace('$', '');
    let sec = 1;
    if (col.indexOf('s') !== -1) {
      sec = 1;
    } else if (col.indexOf('m') !== -1) {
      sec = 60;
    } else if (col.indexOf('h') !== -1) {
      sec = 3600;
    } else if (col.indexOf('d') !== -1) {
      sec = 3600 * 24;
    }
    col = col.replace(/[smhd]/g, '');
    let v = parseInt(col, 10);
    v = v * sec;
    console.log(old, v, col, sec, query);
    query = query.replace(old, String(v));
  });
  if (query.indexOf('#time_end') !== -1) {
    query = query.replace('#time_end', String(options.range.to.unix() / 1000));
  }
  if (query.indexOf('#time_begin') !== -1) {
    query = query.replace('#time_begin', String(options.range.from.unix() / 1000));
  }
  return query;
}
